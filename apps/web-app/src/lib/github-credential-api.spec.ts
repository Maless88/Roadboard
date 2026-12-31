import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { enDict } from './i18n/en';
import { githubSaveErrorMessage } from './github-credential-messages';


const GITHUB_TOKEN = `github_pat_${'R'.repeat(30)}`;


describe('saveGithubCredential', () => {

  let server: Server;
  let seen: { method?: string; url?: string; body: string }[] = [];
  let status = 307;
  let save: typeof import('./api').saveGithubCredential;


  beforeAll(async () => {

    server = createServer((req, res) => {

      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url, body });

        if (req.url === '/github/credential' && status >= 300 && status < 400) {
          res.writeHead(status, { location: '/elsewhere' });
          res.end('redirect body');
          return;
        }

        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ configured: true, githubLogin: 'octo', validatedAt: '2026-01-01T00:00:00Z' }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    // `api.ts` reads CORE_API_URL when it loads.
    process.env.CORE_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    ({ saveGithubCredential: save } = await import('./api'));
  });


  afterAll(async () => {

    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });


  it.each([301, 302, 303, 307, 308])('does not follow a %s and reports it as an error', async (code) => {

    seen = [];
    status = code;

    const res = await save('session-token', GITHUB_TOKEN);

    expect(res).toEqual({ ok: false, status: code });
    expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual(['PUT /github/credential']);
    expect(githubSaveErrorMessage(enDict, code)).toBe(`The token was not saved (error ${code}).`);
  });


  it('control: a 200 is a success, sent once with the token in the body', async () => {

    seen = [];
    status = 200;

    expect(await save('session-token', GITHUB_TOKEN)).toEqual({ ok: true });
    expect(seen).toHaveLength(1);
    expect(JSON.parse(seen[0].body)).toEqual({ token: GITHUB_TOKEN });
  });
});
