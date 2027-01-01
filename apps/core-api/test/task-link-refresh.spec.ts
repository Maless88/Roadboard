import { readdirSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, relative } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { inspect } from 'node:util';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Logger, type LoggerService } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient } from '@roadboard/database';

import { encryptSecret } from '../src/common/crypto.util';


// Real-Postgres check of the "refresh status" endpoint of the task <-> GitHub links, against a fake
// GitHub on node:http that records every request. Needs auth-access of this checkout on
// 127.0.0.1:13002 against the same database.
// The Nest app is loaded from the compiled `dist/` (build core-api first): Vitest compiles with
// esbuild, which emits no decorator metadata, so DTO validation would not run on `src/`.
// Run: PORTABLE_TEST_DATABASE_URL=... vitest run --config test/vitest.config.ts test/task-link-refresh.spec.ts
const DB_URL = process.env.PORTABLE_TEST_DATABASE_URL;
const AUTH_HOST = '127.0.0.1';
const AUTH_PORT = '13002';
const AUTH_URL = `http://${AUTH_HOST}:${AUTH_PORT}`;

const PASSWORD = 'task-link-refresh-spec-pw';
// W owns both projects. A and D see the repository, B does not, C has no token, E is used for one
// long wait; all of them have `project.read` on X only. N has no grant.
const USERNAMES = ['link-refresh-w', 'link-refresh-a', 'link-refresh-b', 'link-refresh-c', 'link-refresh-d', 'link-refresh-e', 'link-refresh-n'];
const SLUG_X = 'link-refresh-project-x';
const SLUG_Y = 'link-refresh-project-y';
const TOKEN_CANARY = 'TOKENCANARY5b2d';
const TITLE_CANARY = 'TITLECANARY5b2d';
const TOKEN_A = `github_pat_${TOKEN_CANARY}${'a'.repeat(30)}`;
const TOKEN_B = `github_pat_${TOKEN_CANARY}${'b'.repeat(30)}`;
const TOKEN_D = `github_pat_${TOKEN_CANARY}${'d'.repeat(30)}`;
const TOKEN_E = `github_pat_${TOKEN_CANARY}${'e'.repeat(30)}`;
const TITLE_A = `${TITLE_CANARY} for A`;
const TITLE_D = `${TITLE_CANARY} for D`;
const LOG_MARKER = 'LINK-REFRESH-LOG-CONTROL-5b2d';
const TASK_MARKER = 'LINK-REFRESH-TASK-5b2d';
const ENC_KEY = 'task-link-refresh-spec-encryption-key';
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


interface RefreshView {
  results: Array<{ linkId: string; result: string; repo?: string; title?: string; state?: string }>;
  retryAfterSeconds: number | null;
}


type Handler = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;


function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {

  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}


/** What each token can read: A and D see everything under their own title, all others get a 404. */
const answerByToken: Handler = (req, res) => {

  const title = { [`Bearer ${TOKEN_A}`]: TITLE_A, [`Bearer ${TOKEN_D}`]: TITLE_D }[req.headers.authorization ?? ''];

  if (title === undefined) {
    json(res, 404, { message: 'Not Found' });
    return;
  }

  const isPull = req.url?.includes('/pulls/');
  json(res, 200, { title, state: isPull ? 'closed' : 'open', ...(isPull ? { merged_at: '2026-01-01T00:00:00Z' } : {}) });
};


/** Sends the headers of a 401, then closes the connection in the middle of the body. */
const brokenUnauthorized: Handler = async (_req, res) => {

  res.writeHead(401, { 'content-type': 'application/json', 'content-length': '100' });
  res.write('{"message":');
  await sleep(50);
  res.destroy();
};


describe.skipIf(!DB_URL)('refresh of task GitHub links (real Postgres, fake GitHub)', () => {

  let app: NestFastifyApplication;
  let prisma: PrismaClient;
  let fake: Server;
  let fakeUrl = '';
  let elsewhere: Server;
  let elsewhereUrl = '';
  let elsewhereHits = 0;
  let handler: Handler = answerByToken;
  let originalFetch: typeof fetch;
  let projectX = '';
  let projectY = '';
  let phaseX = '';
  let phaseY = '';
  let repoX = '';
  let repoX2 = '';
  let repoY = '';
  let taskX = '';
  let taskY = '';
  let linkIssue = '';
  let linkPull = '';

  const session: Record<string, string> = {};
  const userId: Record<string, string> = {};
  const requests: { method?: string; path?: string; authorization?: string }[] = [];
  const outbound: string[] = [];
  const answers: { status: number; body: string }[] = [];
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

    const res = await originalFetch(`${AUTH_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      throw new Error(`auth-access ${path} -> ${res.status}`);
    }

    return (await res.json()) as T;
  }


  async function call(bearer: string | null, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) {

    const headers: Record<string, string> = bearer === null ? {} : { authorization: `Bearer ${bearer}` };

    if (payload !== undefined) {
      headers['content-type'] = 'application/json';
    }

    const res = await app.inject({ method, url, headers, payload: payload === undefined ? undefined : JSON.stringify(payload) });
    answers.push({ status: res.statusCode, body: res.body });

    return res;
  }


  const refreshUrl = (project: string, task: string) => `/projects/${project}/tasks/${task}/links/refresh`;


  /** A refresh that must succeed, with the requests GitHub received meanwhile. */
  async function refresh(user: string, task: string, query = '', payload?: unknown) {

    const before = requests.length;
    const res = await call(session[user], 'POST', `${refreshUrl(projectX, task)}${query}`, payload);

    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe(NO_STORE);

    return { view: JSON.parse(res.body) as RefreshView, raw: res.body, made: requests.slice(before) };
  }


  async function createdId(url: string, payload: unknown): Promise<string> {

    const res = await call(session.w, 'POST', url, payload);
    expect(res.statusCode, res.body).toBe(201);

    return (JSON.parse(res.body) as { id: string }).id;
  }


  /** A task of X with `count` issue links, numbered from 1 in the order they are read. */
  async function taskWithIssues(count: number, repositoryId = repoX): Promise<string> {

    const taskId = await createdId('/tasks', { projectId: projectX, phaseId: phaseX, title: 'Refresh task' });
    await prisma.taskExternalLink.createMany({
      data: Array.from({ length: count }, (_, i) => ({
        taskId, projectId: projectX, repositoryId, kind: 'issue', number: i + 1, createdAt: new Date(1_700_000_000_000 + i),
      })),
    });

    return taskId;
  }


  const results = (view: RefreshView) => view.results.map((r) => r.result);

  const rows = async () => JSON.stringify([
    await prisma.task.findMany({ where: { projectId: { in: [projectX, projectY] } }, orderBy: { id: 'asc' } }),
    await prisma.taskExternalLink.findMany({ orderBy: { id: 'asc' } }),
    await prisma.githubCredential.findMany({ orderBy: { id: 'asc' } }),
  ]);


  async function until(condition: () => boolean): Promise<void> {

    const deadline = Date.now() + 5000;

    while (!condition()) {

      if (Date.now() > deadline) {
        throw new Error('condition not met within 5 s');
      }

      await sleep(5);
    }
  }


  /** Keeps every GitHub answer back until `release` is called. */
  function hold(): () => void {

    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => { release = resolve; });
    handler = async (req, res) => {

      await released;
      await answerByToken(req, res);
    };

    return release;
  }


  /** Tables of every schema with a row whose text contains `text`. */
  async function tablesContaining(text: string): Promise<{ searched: number; hits: string[] }> {

    const tables = await prisma.$queryRaw<Array<{ name: string }>>`
      SELECT format('%I.%I', table_schema, table_name) AS name FROM information_schema.tables
      WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')`;
    const hits: string[] = [];

    for (const { name } of tables) {
      const [{ found }] = await prisma.$queryRawUnsafe<Array<{ found: boolean }>>(
        `SELECT EXISTS (SELECT 1 FROM ${name} AS t WHERE strpos(t::text, $1) > 0) AS found`, text,
      );

      if (found) {
        hits.push(name);
      }
    }

    return { searched: tables.length, hits };
  }


  async function cleanAll(): Promise<void> {

    const users = await prisma.user.findMany({ where: { username: { in: USERNAMES } }, select: { id: true } });
    const userIds = users.map((u) => u.id);
    const teams = await prisma.team.findMany({ where: { slug: { in: USERNAMES } }, select: { id: true } });
    const teamIds = teams.map((t) => t.id);
    const projects = await prisma.project.findMany({
      where: { OR: [{ ownerTeamId: { in: teamIds } }, { ownerUserId: { in: userIds } }, { slug: { in: [SLUG_X, SLUG_Y] } }] },
      select: { id: true },
    });
    const projectIds = projects.map((p) => p.id);

    await prisma.githubCredential.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.taskExternalLink.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.task.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.phase.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.codeRepository.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.projectGrant.deleteMany({
      where: { OR: [{ projectId: { in: projectIds } }, { subjectId: { in: [...userIds, ...teamIds] } }] },
    });
    await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
    await prisma.activityEvent.deleteMany({
      where: { OR: [{ actorUserId: { in: userIds } }, { actorId: { in: userIds } }, { projectId: { in: projectIds } }] },
    });
    await prisma.mcpToken.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.teamMembership.deleteMany({ where: { OR: [{ userId: { in: userIds } }, { teamId: { in: teamIds } }] } });
    await prisma.team.deleteMany({ where: { id: { in: teamIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }


  async function registerAndLogin(username: string): Promise<{ token: string; teamId: string; userId: string }> {

    await authPost('/auth/register', {
      username,
      displayName: username,
      email: `${username}@example.invalid`,
      password: PASSWORD,
      seedDemoProject: false,
    });
    const login = await authPost<{ token: string }>('/auth/login', { username, password: PASSWORD });
    const team = await prisma.team.findUniqueOrThrow({ where: { slug: username } });
    const user = await prisma.user.findFirstOrThrow({ where: { username } });

    return { token: login.token, teamId: team.id, userId: user.id };
  }


  beforeAll(async () => {

    originalFetch = globalThis.fetch;

    fake = createServer((req, res) => {

      requests.push({ method: req.method, path: req.url, authorization: req.headers.authorization });

      if (req.url === '/user') {
        json(res, 200, { login: 'octo', id: 1 });
        return;
      }

      void handler(req, res);
    });
    await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
    fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;

    elsewhere = createServer((_req, res) => {

      elsewhereHits += 1;
      json(res, 200, { title: TITLE_CANARY, state: 'open' });
    });
    await new Promise<void>((resolve) => elsewhere.listen(0, '127.0.0.1', resolve));
    elsewhereUrl = `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}`;

    process.env.DATABASE_URL = DB_URL;
    process.env.AUTH_ACCESS_HOST = AUTH_HOST;
    process.env.AUTH_ACCESS_PORT = AUTH_PORT;
    process.env.REDIS_HOST = '127.0.0.1';
    process.env.REDIS_PORT = '16379';
    process.env.CRED_ENC_KEY = ENC_KEY;
    process.env.GITHUB_API_URL = fakeUrl;

    const health = await originalFetch(`${AUTH_URL}/health`).catch(() => null);

    if (!health?.ok) {
      throw new Error(`auth-access is not running on ${AUTH_URL} (start it from this checkout against the test DB)`);
    }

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
    const { ProjectsModule } = await import('../dist/modules/projects/projects.module');
    const { PhasesModule } = await import('../dist/modules/phases/phases.module');
    const { TasksModule } = await import('../dist/modules/tasks/tasks.module');
    const { TaskLinksModule } = await import('../dist/modules/github/task-links/task-links.module');
    const { configureApp } = await import('../dist/configure-app');

    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, CommonModule, ProjectsModule, PhasesModule, TasksModule, TaskLinksModule],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.useLogger(recordingLogger);
    await configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    let teamW = '';

    for (const username of USERNAMES) {
      const user = await registerAndLogin(username);
      const key = username.slice(-1);
      session[key] = user.token;
      userId[key] = user.userId;

      if (key === 'w') {
        teamW = user.teamId;
      }
    }

    projectX = await createdId('/projects', { name: 'Link refresh X', slug: SLUG_X, ownerTeamId: teamW });
    projectY = await createdId('/projects', { name: 'Link refresh Y', slug: SLUG_Y, ownerTeamId: teamW });
    phaseX = await createdId('/phases', { projectId: projectX, title: 'Phase X' });
    phaseY = await createdId('/phases', { projectId: projectY, title: 'Phase Y' });
    taskX = await createdId('/tasks', { projectId: projectX, phaseId: phaseX, title: TASK_MARKER });
    taskY = await createdId('/tasks', { projectId: projectY, phaseId: phaseY, title: 'Task of Y' });

    await prisma.projectGrant.createMany({
      data: ['a', 'b', 'c', 'd', 'e'].map((key) => ({
        projectId: projectX, subjectType: 'user' as const, subjectId: userId[key], grantType: 'project.read' as const,
      })),
    });
    await prisma.githubCredential.createMany({
      data: Object.entries({ a: TOKEN_A, b: TOKEN_B, d: TOKEN_D, e: TOKEN_E }).map(([key, token]) => ({
        userId: userId[key], tokenEncrypted: encryptSecret(token), githubLogin: `octo-${key}`, validatedAt: new Date(), version: key,
      })),
    });

    const newRepo = async (projectId: string, name: string, repoUrl: string) => (await prisma.codeRepository.create({
      data: { projectId, name, repoUrl, provider: 'github' },
    })).id;
    repoX = await newRepo(projectX, 'widgets', 'https://github.com/acme/widgets.git');
    repoX2 = await newRepo(projectX, 'gadgets', 'https://github.com/Acme/Gadgets');
    repoY = await newRepo(projectY, 'other', 'https://github.com/other/secret-y');

    const newLink = async (projectId: string, taskId: string, repositoryId: string, kind: string, number: number) =>
      (await prisma.taskExternalLink.create({
        data: { projectId, taskId, repositoryId, kind, number, createdAt: new Date(1_700_000_000_000 + number) },
      })).id;
    linkIssue = await newLink(projectX, taskX, repoX, 'issue', 12);
    linkPull = await newLink(projectX, taskX, repoX2, 'pull_request', 34);
    await newLink(projectY, taskY, repoY, 'issue', 1);

    // From here on, every outbound fetch of the app (this process) is recorded.
    globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      outbound.push(typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url);
      return originalFetch(input, init);
    }) as typeof fetch;
  }, 90_000);


  afterEach(() => {

    handler = answerByToken;
  });


  afterAll(async () => {

    globalThis.fetch = originalFetch;
    await app?.close();

    for (const server of [fake, elsewhere]) {
      server?.closeAllConnections();
      await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    }

    if (prisma) {
      await cleanAll();
      await prisma.$disconnect();
    }

    restorers.forEach((restore) => restore());
    delete process.env.GITHUB_API_URL;
  }, 60_000);


  describe('who reads what', () => {

    it.each([['a', TOKEN_A, TITLE_A], ['d', TOKEN_D, TITLE_D]])('user %s gets only what the own token read; no row changes', async (user, token, title) => {

      const before = await rows();
      const { view, made } = await refresh(user, taskX);

      expect(view).toEqual({
        results: [
          { linkId: linkIssue, result: 'ok', repo: 'acme/widgets', title, state: 'open' },
          { linkId: linkPull, result: 'ok', repo: 'acme/gadgets', title, state: 'merged' },
        ],
        retryAfterSeconds: null,
      });
      expect(made).toEqual([
        { method: 'GET', path: '/repos/acme/widgets/issues/12', authorization: `Bearer ${token}` },
        { method: 'GET', path: '/repos/Acme/Gadgets/pulls/34', authorization: `Bearer ${token}` },
      ]);
      expect(await rows()).toBe(before);
    });


    it('B cannot read the repository and C has no token, also with the userId of A in query or body', async () => {

      const attempts: Array<[string, unknown]> = [
        ['', undefined], [`?userId=${userId.a}`, undefined], ['', { userId: userId.a }],
      ];

      for (const [query, payload] of attempts) {
        const b = await refresh('b', taskX, query, payload);
        expect(results(b.view)).toEqual(['unavailable', 'unavailable']);
        expect(b.made.map((r) => r.authorization)).toEqual([`Bearer ${TOKEN_B}`, `Bearer ${TOKEN_B}`]);
        expect(b.raw).not.toContain(TITLE_CANARY);

        const c = await refresh('c', taskX, query, payload);
        expect(results(c.view)).toEqual(['no_token', 'no_token']);
        expect(c.made).toEqual([]);
        expect(c.raw).not.toContain(TITLE_CANARY);
      }
    });


    it('refused callers and other projects make no request, and the answers are no-store', async () => {

      const mcp = await authPost<{ token: string }>('/tokens', {
        userId: userId.a, name: 'link-refresh-spec', scopes: ['project.read'],
      });
      // Positive control: auth-access accepts the token, so a refusal is not a 401 in disguise.
      expect((await authPost<{ userId: string }>('/tokens/validate', { token: mcp.token })).userId).toBe(userId.a);

      const before = requests.length;
      const url = refreshUrl(projectX, taskX);
      const attempts: Array<[string, string | null, string, unknown, number]> = [
        ['MCP token', mcp.token, url, undefined, 403],
        ['no session', null, url, undefined, 401],
        ['no grant', session.n, url, undefined, 403],
        ['no grant on Y', session.a, refreshUrl(projectY, taskY), undefined, 403],
        ['task of Y under X', session.a, refreshUrl(projectX, taskY), undefined, 404],
        ['unknown task', session.a, refreshUrl(projectX, 'no-such-task'), undefined, 404],
        ['projectId in the query', session.a, `${refreshUrl(projectY, taskY)}?projectId=${projectX}`, undefined, 400],
        ['projectId in the body', session.a, refreshUrl(projectY, taskY), { projectId: projectX }, 400],
      ];

      for (const [name, bearer, target, payload, status] of attempts) {
        const res = await call(bearer, 'POST', target, payload);

        expect(res.statusCode, `${name}: ${res.body}`).toBe(status);
        expect(res.headers['cache-control'], name).toBe(NO_STORE);
      }

      expect(requests.length).toBe(before);
    });


    it('reading the links and the task makes no request', async () => {

      const before = requests.length;

      for (const url of [`/projects/${projectX}/task-links`, `/tasks?projectId=${projectX}`, `/tasks/${taskX}`]) {
        const res = await call(session.a, 'GET', url);
        expect(res.statusCode, `${url}: ${res.body}`).toBe(200);
      }

      expect(requests.length).toBe(before);
    });
  });


  describe('a rejected token', () => {

    it('401 on the first link -> one request, no row changes', async () => {

      const before = await rows();
      handler = (_req, res) => json(res, 401, { message: 'Bad credentials' });
      const { view, made } = await refresh('a', taskX);

      expect(view).toEqual({
        results: [{ linkId: linkIssue, result: 'token_rejected' }, { linkId: linkPull, result: 'not_attempted' }],
        retryAfterSeconds: null,
      });
      expect(made).toHaveLength(1);
      expect(await rows()).toBe(before);
    });


    it.each<[string, Handler]>([
      ['401', (_req, res) => json(res, 401, { message: 'Bad credentials' })],
      ['401 with a broken body', brokenUnauthorized],
    ])('%s on the second link -> no title or state in the answer', async (_name, reject) => {

      const task = await taskWithIssues(3);
      handler = (req, res) => (req.url?.endsWith('/1') ? answerByToken(req, res) : reject(req, res));
      const { view, raw, made } = await refresh('a', task);

      expect(results(view)).toEqual(['token_rejected', 'token_rejected', 'not_attempted']);
      expect(view.results.every((r) => Object.keys(r).sort().join() === 'linkId,result')).toBe(true);
      expect(raw).not.toContain(TITLE_CANARY);
      expect(made).toHaveLength(2);
    });
  });


  describe('request limits', () => {

    it.each<[string, string, Handler]>([
      ['429', 'rate_limited', (_req, res) => json(res, 429, {}, { 'retry-after': '3' })],
      ['403 + retry-after', 'rate_limited', (_req, res) => json(res, 403, {}, { 'retry-after': '3' })],
      ['403 + remaining 0', 'rate_limited', (_req, res) => json(res, 403, {}, {
        'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3),
      })],
      ['200 + remaining 0', 'ok', (_req, res) => json(res, 200, { title: TITLE_A, state: 'open' }, {
        'x-ratelimit-remaining': '0', 'retry-after': '3',
      })],
    ])('%s -> stop and wait; nothing is sent until the wait is over', async (_name, result, limited) => {

      handler = limited;
      const first = await refresh('a', taskX);
      handler = answerByToken;

      expect(results(first.view)).toEqual([result, 'not_attempted']);
      expect(first.made).toHaveLength(1);
      expect(first.view.retryAfterSeconds).toBeGreaterThanOrEqual(2);
      expect(first.view.retryAfterSeconds).toBeLessThanOrEqual(3);

      const waiting = await refresh('a', taskX);
      expect(results(waiting.view)).toEqual(['rate_limited', 'rate_limited']);
      expect(waiting.view.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(waiting.made).toEqual([]);

      const saved = await call(session.a, 'PUT', '/github/credential', { token: TOKEN_A });
      expect(saved.statusCode, saved.body).toBe(200);
      const stillWaiting = await refresh('a', taskX);
      expect(results(stillWaiting.view)).toEqual(['rate_limited', 'rate_limited']);
      expect(stillWaiting.made).toEqual([]);

      await sleep(3100);
      const after = await refresh('a', taskX);
      expect(results(after.view)).toEqual(['ok', 'ok']);
      expect(after.made).toHaveLength(2);
    });


    it('403 with only a rate limit message -> default wait of 60 seconds, for this user only', async () => {

      handler = (_req, res) => json(res, 403, { message: 'You have exceeded a secondary rate limit.' });
      const first = await refresh('e', taskX);
      handler = answerByToken;

      expect(results(first.view)).toEqual(['rate_limited', 'not_attempted']);
      expect(first.view.retryAfterSeconds).toBe(60);
      expect((await refresh('e', taskX)).made).toEqual([]);
      expect((await refresh('a', taskX)).made).toHaveLength(2);
    });
  });


  describe('requests', () => {

    it('a redirect to another server is not followed', async () => {

      handler = (_req, res) => {

        res.writeHead(302, { location: `${elsewhereUrl}/repos/acme/widgets/issues/12` });
        res.end();
      };
      const { view, made } = await refresh('a', taskX);

      expect(results(view)).toEqual(['error', 'error']);
      expect(made).toHaveLength(2);
      expect(elsewhereHits).toBe(0);
    });


    it('20 links -> exactly 20 requests, never two open at once', async () => {

      const task = await taskWithIssues(20);
      let open = 0;
      let maxOpen = 0;
      handler = async (req, res) => {

        open += 1;
        maxOpen = Math.max(maxOpen, open);
        await sleep(10);
        open -= 1;
        await answerByToken(req, res);
      };
      const { view, made } = await refresh('a', task);

      expect(results(view)).toEqual(Array(20).fill('ok'));
      expect(made.map((r) => r.path)).toEqual(Array.from({ length: 20 }, (_, i) => `/repos/acme/widgets/issues/${i + 1}`));
      expect(maxOpen).toBe(1);
    });


    it('one refresh at a time per user; a new one works afterwards, also after a failed one', async () => {

      const before = requests.length;
      const release = hold();
      const first = refresh('a', taskX);

      try {

        await until(() => requests.length > before);
        const second = await call(session.a, 'POST', refreshUrl(projectX, taskX));
        expect(second.statusCode, second.body).toBe(409);
        expect(second.headers['cache-control']).toBe(NO_STORE);
        expect(requests.length).toBe(before + 1);
      } finally {

        release();
      }

      expect(results((await first).view)).toEqual(['ok', 'ok']);
      expect(results((await refresh('a', taskX)).view)).toEqual(['ok', 'ok']);

      expect((await call(session.a, 'POST', refreshUrl(projectX, 'no-such-task'))).statusCode).toBe(404);
      expect(results((await refresh('a', taskX)).view)).toEqual(['ok', 'ok']);
    });


    it('a repository URL changed meanwhile -> `repo` is the one that was requested', async () => {

      const moving = (await prisma.codeRepository.create({
        data: { projectId: projectX, name: 'moving', repoUrl: 'https://github.com/acme/before', provider: 'github' },
      })).id;
      const task = await taskWithIssues(1, moving);
      const before = requests.length;
      const release = hold();
      const pending = refresh('a', task);

      try {

        await until(() => requests.length > before);
        await prisma.codeRepository.update({ where: { id: moving }, data: { repoUrl: 'https://github.com/acme/after' } });
      } finally {

        release();
      }

      const { view, made } = await pending;
      expect(made.map((r) => r.path)).toEqual(['/repos/acme/before/issues/1']);
      expect(view.results[0]).toMatchObject({ result: 'ok', repo: 'acme/before' });
    });
  });


  it('titles and tokens are in no table, log or error answer, and only the fake GitHub was contacted', async () => {

    // Positive controls: the search finds a stored text, and the log capture works.
    const control = await tablesContaining(TASK_MARKER);
    expect(control.hits).toContain('public.tasks');
    new Logger('TaskLinkRefreshSpec').log({ nested: { marker: LOG_MARKER } });
    const logs = captured.join('\n');
    expect(logs).toContain(LOG_MARKER);

    for (const canary of [TITLE_CANARY, TOKEN_CANARY]) {
      const { searched, hits } = await tablesContaining(canary);
      expect(searched).toBeGreaterThan(10);
      expect(hits, canary).toEqual([]);
      expect(logs.includes(canary), canary).toBe(false);
      expect(answers.filter((a) => a.status >= 400 && a.body.includes(canary))).toEqual([]);
    }

    expect(answers.some((a) => a.status >= 400)).toBe(true);
    expect(answers.some((a) => a.body.includes(TOKEN_CANARY))).toBe(false);
    expect(outbound.length).toBeGreaterThan(0);
    expect(outbound.filter((url) => !url.startsWith(`${AUTH_URL}/`) && !url.startsWith(`${fakeUrl}/`))).toEqual([]);
  });
});
