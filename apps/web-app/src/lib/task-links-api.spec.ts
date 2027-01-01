import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';


const LINK = { repositoryId: 'repo-1', kind: 'issue' as const, number: 12 };


describe('task link API functions', () => {

  let server: Server;
  let seen: { method?: string; url?: string; headers: IncomingHttpHeaders; body: string }[] = [];
  let status = 200;
  let answer = '[]';
  let api: typeof import('./api');


  async function closeServer(): Promise<void> {

    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }


  beforeAll(async () => {

    server = createServer((req, res) => {

      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url, headers: req.headers, body });
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(status === 204 ? undefined : answer);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    // `api.ts` reads CORE_API_URL when it loads.
    process.env.CORE_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    api = await import('./api');
  });


  beforeEach(() => {

    seen = [];
    answer = '[]';
  });


  afterAll(closeServer);


  it('lists with an encoded project id and rejects on a non-2xx answer', async () => {

    status = 200;
    expect(await api.listTaskLinks('session-token', 'p/1')).toEqual([]);
    expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual(['GET /projects/p%2F1/task-links']);

    status = 500;
    await expect(api.listTaskLinks('session-token', 'p/1')).rejects.toThrow('500');
  });


  it('creates with a POST, encoded path and JSON body', async () => {

    status = 201;
    expect(await api.createTaskLink('session-token', 'p/1', 't?2', LINK)).toEqual({ ok: true });
    expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual(['POST /projects/p%2F1/tasks/t%3F2/links']);
    expect(seen[0].headers['content-type']).toBe('application/json');
    expect(JSON.parse(seen[0].body)).toEqual(LINK);
  });


  it('deletes with an encoded path, no body and no Content-Type', async () => {

    status = 204;
    expect(await api.deleteTaskLink('session-token', 'p/1', 't?2', 'l#3')).toEqual({ ok: true });
    expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual(['DELETE /projects/p%2F1/tasks/t%3F2/links/l%233']);
    expect(seen[0].headers.authorization).toBe('Bearer session-token');
    expect(seen[0].headers['content-type']).toBeUndefined();
    expect(seen[0].body).toBe('');
  });


  it('refreshes with a POST, encoded path, no-store, no body and no Content-Type', async () => {

    const data = { results: [{ linkId: 'l', result: 'no_token' }], retryAfterSeconds: null };
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    status = 200;
    answer = JSON.stringify(data);

    expect(await api.refreshTaskLinks('session-token', 'p/1', 't?2')).toEqual({ ok: true, data });
    expect(fetchSpy.mock.calls[0][1]?.cache).toBe('no-store');
    fetchSpy.mockRestore();

    expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual(['POST /projects/p%2F1/tasks/t%3F2/links/refresh']);
    expect(seen[0].headers.authorization).toBe('Bearer session-token');
    expect(seen[0].headers['content-type']).toBeUndefined();
    expect(seen[0].body).toBe('');
  });


  it('a failed refresh gives the status only, never the server message', async () => {

    status = 409;
    answer = JSON.stringify({ message: 'server text' });
    expect(await api.refreshTaskLinks('session-token', 'p', 't')).toEqual({ ok: false, status: 409 });
  });


  it.each([403, 409])('passes status %s through', async (code) => {

    status = code;
    expect(await api.createTaskLink('session-token', 'p', 't', LINK)).toEqual({ ok: false, status: code });
    expect(await api.deleteTaskLink('session-token', 'p', 't', 'l')).toEqual({ ok: false, status: code });
  });


  // Last: it closes the server.
  it('reports status 0 when the API is unreachable', async () => {

    await closeServer();
    expect(await api.createTaskLink('session-token', 'p', 't', LINK)).toEqual({ ok: false, status: 0 });
    expect(await api.deleteTaskLink('session-token', 'p', 't', 'l')).toEqual({ ok: false, status: 0 });
    expect(await api.refreshTaskLinks('session-token', 'p', 't')).toEqual({ ok: false, status: 0 });
  });
});
