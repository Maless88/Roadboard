import { readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, relative } from 'node:path';
import { inspect } from 'node:util';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Logger, type LoggerService } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient } from '@roadboard/database';

import { decryptSecret } from '../src/common/crypto.util';


// Real-Postgres check of the per-user GitHub credential, against a fake GitHub on node:http.
// Needs auth-access of this checkout on 127.0.0.1:13002 against the same database.
// The Nest app is loaded from the compiled `dist/` (build core-api first): Vitest compiles with
// esbuild, which emits no decorator metadata, so DTO validation would not run on `src/`.
// Run: PORTABLE_TEST_DATABASE_URL=... vitest run --config test/vitest.config.ts test/github-credential.spec.ts
const DB_URL = process.env.PORTABLE_TEST_DATABASE_URL;
const AUTH_HOST = '127.0.0.1';
const AUTH_PORT = '13002';
const AUTH_URL = `http://${AUTH_HOST}:${AUTH_PORT}`;

const PASSWORD = 'github-credential-spec-pw';
const USER_A = 'gh-cred-a';
const USER_B = 'gh-cred-b';

const CANARY = 'CANARY7c1e';
const VALID_TOKEN = `github_pat_${CANARY}${'x'.repeat(30)}`;
const OTHER_TOKEN = `github_pat_${'B'.repeat(40)}`;
const REJECTED_CANARY = 'CANARYREJ9';
const REJECTED_SHORT = `github_pat_${REJECTED_CANARY}`;
const REJECTED_CR = `github_pat_${REJECTED_CANARY}${'r'.repeat(20)}\r`;
const UPSTREAM_MARKER = 'UPSTREAM-BODY-7c1e';
const LOG_MARKER = 'GH-CRED-LOG-CONTROL-7c1e';
const STRUCTURED_LOG_MARKER = 'GH-CRED-LOG-OBJECT-7c1e';
const ENC_KEY = 'github-credential-spec-encryption-key';
const NO_STORE = 'private, no-store';
const CORE_API = join(__dirname, '..');


/** Fails fast when `dist/modules/github` is older than its sources. */
function assertGithubDistIsFresh(): void {

  const srcDir = join(CORE_API, 'src', 'modules', 'github');
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]);

  for (const file of walk(srcDir).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))) {
    const built = join(CORE_API, 'dist', relative(join(CORE_API, 'src'), file)).replace(/\.ts$/, '.js');
    let builtAt = 0;

    try {

      builtAt = statSync(built).mtimeMs;
    } catch {

      builtAt = 0;
    }

    if (builtAt < statSync(file).mtimeMs) {
      throw new Error(`core-api dist is stale for ${relative(CORE_API, file)}: run the core-api build first`);
    }
  }
}


type Scenario = (res: ServerResponse) => void;


function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {

  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}


const SCENARIOS: Record<string, Scenario> = {
  okA: (res) => json(res, 200, { login: 'octo-a', id: 1 }, { 'x-ratelimit-remaining': '4999' }),
  okB: (res) => json(res, 200, { login: 'octo-b', id: 2 }),
  unauthorized: (res) => json(res, 401, { message: `Bad credentials ${UPSTREAM_MARKER}` }),
  remainingZero: (res) => json(res, 403, { message: UPSTREAM_MARKER }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '9999999999' }),
  retryAfter: (res) => json(res, 403, { message: UPSTREAM_MARKER }, { 'retry-after': '60', 'x-ratelimit-remaining': '4000' }),
  tooMany: (res) => json(res, 429, { message: UPSTREAM_MARKER }),
  notFound: (res) => json(res, 404, { message: `Not Found ${UPSTREAM_MARKER}` }),
  serverError: (res) => json(res, 500, { message: UPSTREAM_MARKER }),
  noLogin: (res) => json(res, 200, { id: 3, name: UPSTREAM_MARKER }),
  redirect: (res) => {
    res.writeHead(302, { location: 'https://example.invalid/user' });
    res.end(UPSTREAM_MARKER);
  },
  loginCanary: (res) => json(res, 200, { login: VALID_TOKEN, id: 4 }),
  loginInvalid: (res) => json(res, 200, { login: `-bad login ${UPSTREAM_MARKER}`, id: 5 }),
  secondary: (res) => json(res, 403, { message: `You have exceeded a secondary rate limit. ${UPSTREAM_MARKER}` }, { 'x-ratelimit-remaining': '4000' }),
};


interface FailureCase {
  name: string;
  scenario: string | 'down';
  status: number;
  message: string;
}


const FAILURES: FailureCase[] = [
  { name: '401', scenario: 'unauthorized', status: 400, message: 'GitHub rejected the token.' },
  { name: '403 + x-ratelimit-remaining 0', scenario: 'remainingZero', status: 503, message: 'GitHub is limiting requests; try again later.' },
  { name: '403 + retry-after', scenario: 'retryAfter', status: 503, message: 'GitHub is limiting requests; try again later.' },
  { name: '429', scenario: 'tooMany', status: 503, message: 'GitHub is limiting requests; try again later.' },
  { name: '404', scenario: 'notFound', status: 400, message: 'GitHub refused the token (HTTP 404).' },
  { name: '500', scenario: 'serverError', status: 502, message: 'GitHub could not be reached.' },
  { name: '200 without login', scenario: 'noLogin', status: 502, message: 'GitHub returned an unexpected answer.' },
  { name: '302', scenario: 'redirect', status: 502, message: 'GitHub could not be reached.' },
  { name: 'server down', scenario: 'down', status: 502, message: 'GitHub could not be reached.' },
  { name: '200 with the token as login', scenario: 'loginCanary', status: 502, message: 'GitHub returned an unexpected answer.' },
  { name: '200 with an invalid login', scenario: 'loginInvalid', status: 502, message: 'GitHub returned an unexpected answer.' },
  { name: 'secondary limit 403 with only a message', scenario: 'secondary', status: 503, message: 'GitHub is limiting requests; try again later.' },
];


describe.skipIf(!DB_URL)('GitHub credential per user (real Postgres, fake GitHub)', () => {

  let app: NestFastifyApplication;
  let prisma: PrismaClient;
  let fake: Server;
  let fakeUrl = '';
  let downUrl = '';
  let scenario = 'okA';
  let tokenA = '';
  let tokenB = '';
  let userIdA = '';
  let userIdB = '';
  let expectedGithubRequests = 0;

  const githubRequests: { method?: string; url?: string; headers: IncomingHttpHeaders }[] = [];
  const responseBodies: string[] = [];
  const captured: string[] = [];
  const restorers: (() => void)[] = [];


  /** Objects are expanded, so a secret inside one cannot hide behind `[object Object]`. */
  function record(args: unknown[]): void {

    captured.push(args.map((a) => inspect(a, { depth: null, breakLength: Infinity })).join(' '));
  }


  const recordingLogger: LoggerService = {
    log: (...args: unknown[]) => record(args),
    error: (...args: unknown[]) => record(args),
    warn: (...args: unknown[]) => record(args),
    debug: (...args: unknown[]) => record(args),
    verbose: (...args: unknown[]) => record(args),
    fatal: (...args: unknown[]) => record(args),
  };


  function captureStream(stream: NodeJS.WriteStream): void {

    const original = stream.write.bind(stream);
    const spy = vi.spyOn(stream, 'write').mockImplementation(((chunk: unknown, ...rest: unknown[]) => {
      captured.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8'));
      return (original as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof stream.write);
    restorers.push(() => spy.mockRestore());
  }


  async function authPost<T>(path: string, body: unknown): Promise<T> {

    const res = await fetch(`${AUTH_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      throw new Error(`auth-access ${path} -> ${res.status}`);
    }

    return (await res.json()) as T;
  }


  async function call(method: 'GET' | 'PUT' | 'DELETE', bearer: string | null, payload?: unknown) {

    const headers: Record<string, string> = {};

    if (bearer !== null) {
      headers.authorization = `Bearer ${bearer}`;
    }

    if (payload !== undefined) {
      headers['content-type'] = 'application/json';
    }

    const res = await app.inject({
      method,
      url: '/github/credential',
      headers,
      payload: payload === undefined ? undefined : JSON.stringify(payload),
    });
    responseBodies.push(res.body);

    return res;
  }


  /** Every PUT that passes validation makes exactly one `GET /user` (none when GitHub is down). */
  async function putToken(bearer: string, token: string, scenarioName: string | 'down') {

    const before = githubRequests.length;
    const expected = scenarioName === 'down' ? 0 : 1;

    if (scenarioName === 'down') {
      process.env.GITHUB_API_URL = downUrl;
    } else {
      scenario = scenarioName;
      process.env.GITHUB_API_URL = fakeUrl;
    }

    expectedGithubRequests += expected;

    try {

      const res = await call('PUT', bearer, { token });
      const made = githubRequests.slice(before);

      expect(made.length, `GitHub requests for this PUT (${scenarioName})`).toBe(expected);
      expect(made.every((r) => r.method === 'GET' && r.url === '/user')).toBe(true);

      return res;
    } finally {

      process.env.GITHUB_API_URL = fakeUrl;
    }
  }


  async function rowOf(userId: string) {

    return prisma.githubCredential.findUnique({ where: { userId } });
  }


  async function cleanAll(): Promise<void> {

    const users = await prisma.user.findMany({ where: { username: { in: [USER_A, USER_B] } }, select: { id: true } });
    const userIds = users.map((u) => u.id);
    const teams = await prisma.team.findMany({ where: { slug: { in: [USER_A, USER_B] } }, select: { id: true } });
    const teamIds = teams.map((t) => t.id);

    await prisma.githubCredential.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.activityEvent.deleteMany({ where: { OR: [{ actorUserId: { in: userIds } }, { actorId: { in: userIds } }] } });
    await prisma.mcpToken.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.teamMembership.deleteMany({ where: { OR: [{ userId: { in: userIds } }, { teamId: { in: teamIds } }] } });
    await prisma.team.deleteMany({ where: { id: { in: teamIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }


  async function registerAndLogin(username: string): Promise<{ token: string; userId: string }> {

    await authPost('/auth/register', {
      username,
      displayName: username,
      email: `${username}@example.invalid`,
      password: PASSWORD,
      seedDemoProject: false,
    });
    const login = await authPost<{ token: string }>('/auth/login', { username, password: PASSWORD });
    const user = await prisma.user.findUniqueOrThrow({ where: { username } });

    return { token: login.token, userId: user.id };
  }


  beforeAll(async () => {

    process.env.DATABASE_URL = DB_URL;
    process.env.AUTH_ACCESS_HOST = AUTH_HOST;
    process.env.AUTH_ACCESS_PORT = AUTH_PORT;
    process.env.REDIS_HOST = '127.0.0.1';
    process.env.REDIS_PORT = '16379';
    process.env.CRED_ENC_KEY = ENC_KEY;

    const health = await fetch(`${AUTH_URL}/health`).catch(() => null);

    if (!health?.ok) {
      throw new Error(`auth-access is not running on ${AUTH_URL} (start it from this checkout against the test DB)`);
    }

    fake = createServer((req, res) => {

      githubRequests.push({ method: req.method, url: req.url, headers: req.headers });
      SCENARIOS[scenario](res);
    });
    await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
    fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;

    const down = createServer();
    await new Promise<void>((resolve) => down.listen(0, '127.0.0.1', resolve));
    downUrl = `http://127.0.0.1:${(down.address() as AddressInfo).port}`;
    await new Promise<void>((resolve) => down.close(() => resolve()));

    process.env.GITHUB_API_URL = fakeUrl;

    captureStream(process.stdout);
    captureStream(process.stderr);

    prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });
    await cleanAll();

    assertGithubDistIsFresh();

    // Imported after the env is set: PrismaModule builds its client at import time.
    const { Test } = await import('@nestjs/testing');
    const { FastifyAdapter } = await import('@nestjs/platform-fastify');
    const { PrismaModule } = await import('../dist/prisma.module');
    const { CommonModule } = await import('../dist/common/common.module');
    const { GithubModule } = await import('../dist/modules/github/github.module');
    const { configureApp } = await import('../dist/configure-app');

    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, CommonModule, GithubModule],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.useLogger(recordingLogger);
    await configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    ({ token: tokenA, userId: userIdA } = await registerAndLogin(USER_A));
    ({ token: tokenB, userId: userIdB } = await registerAndLogin(USER_B));
  }, 60_000);


  afterAll(async () => {

    await app?.close();

    if (prisma) {
      await cleanAll();
      await prisma.$disconnect();
    }

    if (fake) {
      fake.closeAllConnections();
      await new Promise<void>((resolve) => fake.close(() => resolve()));
    }

    restorers.forEach((restore) => restore());
    delete process.env.GITHUB_API_URL;
  }, 60_000);


  it('positive control: a marker logged through Nest Logger is captured', () => {

    new Logger('GithubCredentialSpec').log(LOG_MARKER);

    expect(captured.some((line) => line.includes(LOG_MARKER))).toBe(true);

    new Logger('GithubCredentialSpec').log({ nested: { deeper: { marker: STRUCTURED_LOG_MARKER } } });

    expect(captured.some((line) => line.includes(STRUCTURED_LOG_MARKER))).toBe(true);
  });


  it('GET without a credential -> configured false, no-store', async () => {

    const res = await call('GET', tokenA);

    expect(res.statusCode, res.body).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ configured: false });
    expect(res.headers['cache-control']).toBe(NO_STORE);
  });


  it('unauthenticated requests -> 401 with no-store (set before the guard runs)', async () => {

    for (const res of [await call('GET', null), await call('PUT', null, { token: VALID_TOKEN }), await call('DELETE', null)]) {
      expect(res.statusCode, res.body).toBe(401);
      expect(res.headers['cache-control']).toBe(NO_STORE);
    }
  });


  it('U+0000 in the body -> NUL-guard 400 with no-store, no GitHub call', async () => {

    const requests = githubRequests.length;
    const res = await call('PUT', tokenA, { token: `github_pat_${CANARY}${'n'.repeat(22)}\u0000` });

    expect(res.statusCode, res.body).toBe(400);
    expect(res.headers['cache-control']).toBe(NO_STORE);
    expect(githubRequests.length).toBe(requests);
  });


  it('percent-encoded path /%67ithub/credential: unauthenticated -> 401 with no-store', async () => {

    const res = await app.inject({ method: 'GET', url: '/%67ithub/credential' });
    responseBodies.push(res.body);

    expect(res.statusCode, res.body).toBe(401);
    expect(res.headers['cache-control']).toBe(NO_STORE);
  });


  it('percent-encoded path /%67ithub/credential: authenticated -> 200 with no-store', async () => {

    const res = await app.inject({ method: 'GET', url: '/%67ithub/credential', headers: { authorization: `Bearer ${tokenA}` } });
    responseBodies.push(res.body);

    expect(res.statusCode, res.body).toBe(200);
    expect(JSON.parse(res.body)).toHaveProperty('configured');
    expect(res.headers['cache-control']).toBe(NO_STORE);
  });


  it('control: a route outside /github/ does not get the header from the hook', async () => {

    const res = await app.inject({ method: 'GET', url: '/githubx' });

    expect(res.headers['cache-control']).toBeUndefined();
  });


  it.each(FAILURES)('without a credential, $name -> $status and no row', async ({ scenario: name, status, message }) => {

    const res = await putToken(tokenA, VALID_TOKEN, name);

    expect(res.statusCode, res.body).toBe(status);
    expect(JSON.parse(res.body).message).toBe(message);
    expect(res.headers['cache-control']).toBe(NO_STORE);
    expect(res.body.includes(UPSTREAM_MARKER)).toBe(false);
    expect(await rowOf(userIdA)).toBeNull();
  });


  it('valid token -> stored encrypted; the fake GitHub saw the canary in Authorization', async () => {

    const before = githubRequests.length;
    const res = await putToken(tokenA, VALID_TOKEN, 'okA');

    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe(NO_STORE);
    const body = JSON.parse(res.body) as { configured: boolean; githubLogin: string; validatedAt: string };
    expect(body.configured).toBe(true);
    expect(body.githubLogin).toBe('octo-a');
    expect(Number.isNaN(Date.parse(body.validatedAt))).toBe(false);
    expect(Object.keys(body).sort()).toEqual(['configured', 'githubLogin', 'validatedAt']);

    const row = await rowOf(userIdA);
    expect(row).not.toBeNull();
    expect(row!.tokenEncrypted).not.toBe(VALID_TOKEN);
    expect(row!.tokenEncrypted.includes(CANARY)).toBe(false);
    expect(decryptSecret(row!.tokenEncrypted)).toBe(VALID_TOKEN);
    expect(row!.githubLogin).toBe('octo-a');

    expect(githubRequests.length).toBe(before + 1);
    const seen = githubRequests[githubRequests.length - 1];
    expect(seen.method).toBe('GET');
    expect(seen.url).toBe('/user');
    expect(seen.headers.authorization).toBe(`Bearer ${VALID_TOKEN}`);
    expect(seen.headers['user-agent']).toBe('RoadBoard');
    expect(seen.headers.accept).toBe('application/vnd.github+json');
    expect(seen.headers['x-github-api-version']).toBe('2022-11-28');
  });


  it('percent-encoded path with a credential -> login only, no-store', async () => {

    const res = await app.inject({ method: 'GET', url: '/%67ithub/credential', headers: { authorization: `Bearer ${tokenA}` } });
    responseBodies.push(res.body);

    expect(res.statusCode, res.body).toBe(200);
    expect(JSON.parse(res.body).githubLogin).toBe('octo-a');
    expect(res.headers['cache-control']).toBe(NO_STORE);
  });


  it('GET with a credential -> login and validation date only', async () => {

    const res = await call('GET', tokenA);

    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe(NO_STORE);
    const body = JSON.parse(res.body) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['configured', 'githubLogin', 'validatedAt']);
    expect(body.githubLogin).toBe('octo-a');
  });


  it('a valid MCP token -> 403 on GET, PUT and DELETE; no GitHub call, row unchanged', async () => {

    const mcp = await authPost<{ token: string }>('/tokens', {
      userId: userIdA,
      name: 'github-credential-spec',
      scopes: ['project.read', 'project.write', 'project.admin'],
    });
    // Positive control: auth-access accepts the token, so a refusal is not a 401 in disguise.
    const valid = await authPost<{ userId: string }>('/tokens/validate', { token: mcp.token });
    expect(valid.userId).toBe(userIdA);

    const before = await rowOf(userIdA);
    const requests = githubRequests.length;

    for (const res of [
      await call('GET', mcp.token),
      await call('PUT', mcp.token, { token: OTHER_TOKEN }),
      await call('DELETE', mcp.token),
    ]) {
      expect(res.statusCode, res.body).toBe(403);
      expect(res.headers['cache-control']).toBe(NO_STORE);
    }

    expect(githubRequests.length).toBe(requests);
    expect(await rowOf(userIdA)).toEqual(before);
  });


  it.each(FAILURES)('with an existing credential, $name -> $status and the row is byte-identical', async ({ scenario: name, status }) => {

    const before = await rowOf(userIdA);
    const res = await putToken(tokenA, OTHER_TOKEN, name);

    expect(res.statusCode, res.body).toBe(status);
    expect(await rowOf(userIdA)).toEqual(before);
  });


  it.each([
    ['too short', REJECTED_SHORT],
    ['trailing CR', REJECTED_CR],
  ])('rejected value (%s) -> 400, no GitHub call, row unchanged, value not echoed', async (_name, token) => {

    const before = await rowOf(userIdA);
    const requests = githubRequests.length;
    const res = await call('PUT', tokenA, { token });

    expect(res.statusCode, res.body).toBe(400);
    expect(res.headers['cache-control']).toBe(NO_STORE);
    expect(res.body.includes(REJECTED_CANARY)).toBe(false);
    expect(githubRequests.length).toBe(requests);
    expect(await rowOf(userIdA)).toEqual(before);
  });


  it('a JSON number is not converted into a token', async () => {

    const requests = githubRequests.length;
    const res = await call('PUT', tokenA, { token: 12345678901234567890 });

    expect(res.statusCode, res.body).toBe(400);
    expect(githubRequests.length).toBe(requests);
  });


  it('a successful PUT replaces the credential with a fresh version', async () => {

    const before = await rowOf(userIdA);
    const res = await putToken(tokenA, VALID_TOKEN, 'okA');

    expect(res.statusCode, res.body).toBe(200);
    const after = await rowOf(userIdA);
    expect(after!.id).toBe(before!.id);
    expect(after!.version).not.toBe(before!.version);
    expect(after!.tokenEncrypted).not.toBe(before!.tokenEncrypted);
    expect(decryptSecret(after!.tokenEncrypted)).toBe(VALID_TOKEN);
  });


  it('no encryption key -> 503, existing row unchanged, no row for a new user; GET still works', async () => {

    const saved = { cred: process.env.CRED_ENC_KEY, jwt: process.env.JWT_SECRET };
    const beforeA = await rowOf(userIdA);

    delete process.env.CRED_ENC_KEY;
    delete process.env.JWT_SECRET;

    try {

      const resA = await putToken(tokenA, VALID_TOKEN, 'okA');
      expect(resA.statusCode, resA.body).toBe(503);
      expect(JSON.parse(resA.body).message).toBe('Encrypted credentials are not enabled on this server.');
      expect(resA.headers['cache-control']).toBe(NO_STORE);
      expect(await rowOf(userIdB)).toBeNull();

      const resB = await putToken(tokenB, OTHER_TOKEN, 'okB');
      expect(resB.statusCode, resB.body).toBe(503);
      expect(await rowOf(userIdB)).toBeNull();

      const get = await call('GET', tokenA);
      expect(get.statusCode).toBe(200);
      expect(JSON.parse(get.body).configured).toBe(true);

      // The bundled Compose file: no CRED_ENC_KEY, JWT_SECRET set to the placeholder.
      process.env.CRED_ENC_KEY = '';
      process.env.JWT_SECRET = 'change-me-in-production';

      const resPlaceholder = await putToken(tokenA, VALID_TOKEN, 'okA');
      expect(resPlaceholder.statusCode, resPlaceholder.body).toBe(503);
      expect(await rowOf(userIdB)).toBeNull();
      expect((await putToken(tokenB, OTHER_TOKEN, 'okB')).statusCode).toBe(503);
      expect(await rowOf(userIdB)).toBeNull();
      expect((await call('DELETE', tokenB)).statusCode).toBe(204);

      process.env.JWT_SECRET = 'github-credential-spec-jwt-secret';

      const resJwt = await putToken(tokenB, OTHER_TOKEN, 'okB');
      expect(resJwt.statusCode, resJwt.body).toBe(200);
      expect(decryptSecret((await rowOf(userIdB))!.tokenEncrypted)).toBe(OTHER_TOKEN);
      // Unreadable once CRED_ENC_KEY is back, and later tests expect no row for B.
      expect((await call('DELETE', tokenB)).statusCode).toBe(204);
    } finally {

      if (saved.cred !== undefined) process.env.CRED_ENC_KEY = saved.cred;

      if (saved.jwt !== undefined) {
        process.env.JWT_SECRET = saved.jwt;
      } else {
        delete process.env.JWT_SECRET;
      }
    }

    expect(await rowOf(userIdA)).toEqual(beforeA);
    expect(await rowOf(userIdB)).toBeNull();
  });


  it('users A and B: each GET/DELETE touches only their own row', async () => {

    const rowA = await rowOf(userIdA);

    const getB = await call('GET', tokenB);
    expect(JSON.parse(getB.body)).toEqual({ configured: false });

    const delB = await call('DELETE', tokenB);
    expect(delB.statusCode).toBe(204);
    expect(delB.headers['cache-control']).toBe(NO_STORE);
    expect(await rowOf(userIdA)).toEqual(rowA);

    const putB = await putToken(tokenB, OTHER_TOKEN, 'okB');
    expect(putB.statusCode, putB.body).toBe(200);
    expect(JSON.parse((await call('GET', tokenB)).body).githubLogin).toBe('octo-b');
    expect(JSON.parse((await call('GET', tokenA)).body).githubLogin).toBe('octo-a');
    expect(await rowOf(userIdA)).toEqual(rowA);

    expect((await call('DELETE', tokenB)).statusCode).toBe(204);
    expect(await rowOf(userIdB)).toBeNull();
    expect(await rowOf(userIdA)).toEqual(rowA);

    // Idempotent.
    expect((await call('DELETE', tokenB)).statusCode).toBe(204);
  });


  it('getTokenFor: the token for the owner, null without a row, null + warning (user id only) when undecryptable', async () => {

    // Node's own require: the same class instance the compiled GithubModule registered.
    const { GithubCredentialService } = createRequire(__filename)('../dist/modules/github/github-credential.service') as
      typeof import('../dist/modules/github/github-credential.service');
    const service = app.get(GithubCredentialService);

    expect(await service.getTokenFor(userIdA)).toBe(VALID_TOKEN);
    expect(await service.getTokenFor(userIdB)).toBeNull();

    await prisma.githubCredential.create({
      data: { userId: userIdB, tokenEncrypted: 'AAAA.BBBB.CCCC', githubLogin: 'octo-b', validatedAt: new Date(), version: 'tampered' },
    });
    const logged = captured.length;

    expect(await service.getTokenFor(userIdB)).toBeNull();
    const warning = captured.slice(logged).join('\n');
    expect(warning).toContain(userIdB);
    expect(warning.includes('AAAA.BBBB.CCCC')).toBe(false);

    const saved = { cred: process.env.CRED_ENC_KEY, jwt: process.env.JWT_SECRET };
    delete process.env.CRED_ENC_KEY;
    delete process.env.JWT_SECRET;

    try {

      expect(await service.getTokenFor(userIdA)).toBeNull();
    } finally {

      if (saved.cred !== undefined) process.env.CRED_ENC_KEY = saved.cred;
      if (saved.jwt !== undefined) process.env.JWT_SECRET = saved.jwt;
    }

    expect((await call('DELETE', tokenB)).statusCode).toBe(204);
  });


  it('DELETE removes the own credential', async () => {

    const res = await call('DELETE', tokenA);

    expect(res.statusCode).toBe(204);
    expect(await rowOf(userIdA)).toBeNull();
    expect(JSON.parse((await call('GET', tokenA)).body)).toEqual({ configured: false });
  });


  it('the fake GitHub saw exactly one GET /user per PUT that reached it, and nothing else', () => {

    expect(expectedGithubRequests).toBeGreaterThan(0);
    expect(githubRequests.length).toBe(expectedGithubRequests);
    expect(githubRequests.every((r) => r.method === 'GET' && r.url === '/user')).toBe(true);
  });


  it('no canary in any response body or captured log; logs did capture the error paths', () => {

    expect(responseBodies.length).toBeGreaterThan(30);

    for (const body of responseBodies) {
      expect(body.includes(CANARY)).toBe(false);
      expect(body.includes(OTHER_TOKEN)).toBe(false);
      expect(body.includes(REJECTED_CANARY)).toBe(false);
      expect(body.includes(UPSTREAM_MARKER)).toBe(false);
    }

    const logs = captured.join('\n');
    expect(logs).toContain(LOG_MARKER);
    expect(logs).toContain('GitHub could not be reached.');
    expect(logs.includes(CANARY)).toBe(false);
    expect(logs.includes(OTHER_TOKEN)).toBe(false);
    expect(logs.includes(REJECTED_CANARY)).toBe(false);
    expect(logs.includes(UPSTREAM_MARKER)).toBe(false);
  });
});
