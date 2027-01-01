import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { githubGet, isRateLimited, retryAfterSeconds, type GithubResponse } from './github-http';


const TOKEN = `github_pat_${'U'.repeat(30)}`;

type Handler = (res: ServerResponse) => void;


describe('githubGet', () => {

  let server: Server;
  let baseUrl = '';
  let handler: Handler = (res) => res.end();
  const seen: { method?: string; url?: string; headers: IncomingHttpHeaders }[] = [];


  beforeAll(async () => {

    server = createServer((req, res) => {

      seen.push({ method: req.method, url: req.url, headers: req.headers });
      handler(res);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });


  afterEach(() => {

    seen.length = 0;
    process.env.GITHUB_API_URL = baseUrl;
  });


  afterAll(async () => {

    delete process.env.GITHUB_API_URL;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });


  it('sends one GET with the GitHub headers and parses a JSON body', async () => {

    process.env.GITHUB_API_URL = `${baseUrl}/`;
    handler = (res) => {
      res.writeHead(200, {
        'content-type': 'application/json',
        'x-ratelimit-remaining': '4999',
        'x-ratelimit-reset': '1700000000',
      });
      res.end(JSON.stringify({ login: 'octo' }));
    };

    const res = await githubGet('/user', TOKEN);

    expect(res).toEqual({
      type: 'response',
      status: 200,
      headers: { rateLimitRemaining: '4999', rateLimitReset: '1700000000', retryAfter: null },
      body: { login: 'octo' },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0].method).toBe('GET');
    expect(seen[0].url).toBe('/user');
    expect(seen[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(seen[0].headers.accept).toBe('application/vnd.github+json');
    expect(seen[0].headers['x-github-api-version']).toBe('2022-11-28');
    expect(seen[0].headers['user-agent']).toBe('RoadBoard');
  });


  it('returns body undefined for a non-JSON body and reads retry-after', async () => {

    process.env.GITHUB_API_URL = baseUrl;
    handler = (res) => {
      res.writeHead(503, { 'content-type': 'text/html', 'retry-after': '30' });
      res.end('<html>down</html>');
    };

    const res = await githubGet('/user', TOKEN);

    expect(res).toEqual({
      type: 'response',
      status: 503,
      headers: { rateLimitRemaining: null, rateLimitReset: null, retryAfter: '30' },
      body: undefined,
    });
  });


  it('keeps status and headers when the connection dies after the headers', async () => {

    process.env.GITHUB_API_URL = baseUrl;
    handler = (res) => {
      res.writeHead(401, { 'content-type': 'application/json', 'content-length': '100', 'retry-after': '30' });
      res.write('{"message":');
      setTimeout(() => res.destroy(), 50);
    };

    expect(await githubGet('/user', TOKEN)).toEqual({
      type: 'response',
      status: 401,
      headers: { rateLimitRemaining: null, rateLimitReset: null, retryAfter: '30' },
      body: undefined,
    });
  });


  it('returns a 3xx as a status and does not follow it', async () => {

    process.env.GITHUB_API_URL = baseUrl;
    handler = (res) => {
      res.writeHead(302, { location: `${baseUrl}/elsewhere` });
      res.end();
    };

    const res = await githubGet('/user', TOKEN);

    expect(res.type === 'response' && res.status).toBe(302);
    expect(seen.map((s) => s.url)).toEqual(['/user']);
  });


  it('times out -> network', async () => {

    process.env.GITHUB_API_URL = baseUrl;
    handler = () => undefined;

    const started = Date.now();
    const res = await githubGet('/user', TOKEN, 200);

    expect(res).toEqual({ type: 'network' });
    expect(Date.now() - started).toBeLessThan(5_000);
    // The request did reach the server before the abort: this is a timeout, not a refused connection.
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe('/user');
  });


  it('server down -> network', async () => {

    const down = createServer();
    await new Promise<void>((resolve) => down.listen(0, '127.0.0.1', resolve));
    const port = (down.address() as AddressInfo).port;
    await new Promise<void>((resolve) => down.close(() => resolve()));
    process.env.GITHUB_API_URL = `http://127.0.0.1:${port}`;

    expect(await githubGet('/user', TOKEN)).toEqual({ type: 'network' });
  });


  it.each([
    'http://example.com',
    'ftp://127.0.0.1',
    'http://10.0.0.1:8080',
    'not a url',
    'https://user:pw@api.github.com',
  ])('refuses base URL %s without sending', async (url) => {

    process.env.GITHUB_API_URL = url;
    // Mocked, so a regression cannot send the request anywhere.
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected fetch'));

    try {

      expect(await githubGet('/user', TOKEN)).toEqual({ type: 'network' });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(seen).toHaveLength(0);
    } finally {

      fetchSpy.mockRestore();
    }
  });


  it('accepts http://localhost for test fakes', async () => {

    process.env.GITHUB_API_URL = baseUrl.replace('127.0.0.1', 'localhost');
    handler = (res) => {
      res.writeHead(204);
      res.end();
    };

    const res = await githubGet('/user', TOKEN);

    expect(res.type).toBe('response');
  });
});


function response(status: number, headers: Partial<Record<'rateLimitRemaining' | 'rateLimitReset' | 'retryAfter', string>>, body?: unknown): GithubResponse {

  return {
    type: 'response',
    status,
    headers: {
      rateLimitRemaining: headers.rateLimitRemaining ?? null,
      rateLimitReset: headers.rateLimitReset ?? null,
      retryAfter: headers.retryAfter ?? null,
    },
    body,
  };
}


describe('isRateLimited', () => {

  it.each<[string, GithubResponse, boolean]>([
    ['429', response(429, {}), true],
    ['403 + remaining 0', response(403, { rateLimitRemaining: '0' }), true],
    ['403 + retry-after', response(403, { retryAfter: '10' }), true],
    ['403 secondary limit by message', response(403, { rateLimitRemaining: '4000' }, { message: 'You have exceeded a secondary Rate Limit.' }), true],
    ['403 other message', response(403, { rateLimitRemaining: '4000' }, { message: 'Resource not accessible' }), false],
    ['403 without body', response(403, {}), false],
    ['401', response(401, { rateLimitRemaining: '0' }), false],
    ['500 with message', response(500, {}, { message: 'rate limit' }), false],
    ['network', { type: 'network' }, false],
  ])('%s', (_name, res, expected) => {

    expect(isRateLimited(res)).toBe(expected);
  });
});


describe('retryAfterSeconds', () => {

  const now = 1_700_000_000_000;

  it('uses a numeric retry-after', () => {

    expect(retryAfterSeconds(response(429, { retryAfter: '42', rateLimitReset: '1700000100' }), now)).toBe(42);
  });


  it('falls back to x-ratelimit-reset minus now', () => {

    expect(retryAfterSeconds(response(403, { retryAfter: 'Wed, 21 Oct 2015 07:28:00 GMT', rateLimitReset: '1700000100' }), now)).toBe(100);
  });


  it('never returns a negative wait', () => {

    expect(retryAfterSeconds(response(403, { rateLimitReset: '1699999000' }), now)).toBe(0);
  });


  it('defaults to 60', () => {

    expect(retryAfterSeconds(response(429, {}), now)).toBe(60);
    expect(retryAfterSeconds({ type: 'network' }, now)).toBe(60);
  });
});
