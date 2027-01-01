import { readdirSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, relative } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient, type Prisma } from '@roadboard/database';


// Real-Postgres check of the task <-> GitHub issue/PR link endpoints. Needs auth-access of this
// checkout on 127.0.0.1:13002 against the same database. Makes no request to GitHub: a fake GitHub
// on node:http is pointed at by GITHUB_API_URL and must record zero requests.
// The Nest app is loaded from the compiled `dist/` (build core-api first): Vitest compiles with
// esbuild, which emits no decorator metadata, so DTO validation would not run on `src/`.
// Run: PORTABLE_TEST_DATABASE_URL=... vitest run --config test/vitest.config.ts test/task-github-links.spec.ts
const DB_URL = process.env.PORTABLE_TEST_DATABASE_URL;
const AUTH_HOST = '127.0.0.1';
const AUTH_PORT = '13002';
const AUTH_URL = `http://${AUTH_HOST}:${AUTH_PORT}`;

const PASSWORD = 'task-links-spec-pw';
const USER_W = 'task-links-w';
const USER_R = 'task-links-r';
const USER_N = 'task-links-n';
const USER_O = 'task-links-o';
const USERNAMES = [USER_W, USER_R, USER_N, USER_O];
const SLUG_X = 'task-links-project-x';
const SLUG_Y = 'task-links-project-y';
const DUPLICATE = 'This task is already linked to that issue or pull request.';
const CAP = 'A task can have at most 20 GitHub links.';
const NO_GITHUB = 'This repository has no github.com URL.';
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


interface LinkView {
  id: string;
  taskId: string;
  repositoryId: string;
  repositoryName: string;
  owner: string | null;
  repo: string | null;
  kind: string;
  number: number;
  url: string | null;
  createdAt: string;
}


describe.skipIf(!DB_URL)('task GitHub links (real Postgres)', () => {

  let app: NestFastifyApplication;
  let prisma: PrismaClient;
  let fake: Server;
  let fakeHits = 0;
  let fakeUrl = '';
  let originalFetch: typeof fetch;
  const outbound: string[] = [];
  let tokenW = '';
  let tokenR = '';
  let tokenN = '';
  let tokenO = '';
  let userR = '';
  let projectX = '';
  let projectY = '';
  let phaseX = '';
  let phaseY = '';
  let taskX = '';
  let taskY = '';
  let repoX = '';
  let repoX2 = '';
  let repoNoGithub = '';
  let repoY = '';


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


  async function call(token: string, method: 'GET' | 'POST' | 'DELETE' | 'PATCH', url: string, payload?: unknown) {

    const headers: Record<string, string> = { authorization: `Bearer ${token}` };

    if (payload !== undefined) {
      headers['content-type'] = 'application/json';
    }

    return app.inject({ method, url, headers, payload: payload === undefined ? undefined : JSON.stringify(payload) });
  }


  async function created<T>(res: Awaited<ReturnType<typeof call>>): Promise<T> {

    expect(res.statusCode, res.body).toBe(201);
    return JSON.parse(res.body) as T;
  }


  const linksUrl = (project: string, task: string) => `/projects/${project}/tasks/${task}/links`;
  const body = (res: Awaited<ReturnType<typeof call>>) => JSON.parse(res.body) as { message: string };

  function link(repositoryId: string, number: number, kind: string = 'issue') {

    return { repositoryId, kind, number };
  }

  async function newTask(token: string, projectId: string, phaseId: string, title: string): Promise<string> {

    return (await created<{ id: string }>(await call(token, 'POST', '/tasks', { projectId, phaseId, title }))).id;
  }

  const newRepo = async (name: string, repoUrl: string) => (await prisma.codeRepository.create({
    data: { projectId: projectX, name, repoUrl, provider: 'github' },
  })).id;


  /** Sends the POST while another transaction holds `change` open, and commits once the POST waits for it. */
  async function postWhileHeld(
    url: string,
    payload: unknown,
    change: (tx: Prisma.TransactionClient) => Promise<unknown>,
  ): ReturnType<typeof call> {

    const requests: ReturnType<typeof call>[] = [];

    try {

      await prisma.$transaction(async (tx) => {

        const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        await change(tx);
        requests.push(call(tokenW, 'POST', url, payload));

        const deadline = Date.now() + 3000;
        let blocked = 0;

        while (blocked === 0) {

          if (Date.now() > deadline) {
            throw new Error('the POST did not wait for the open transaction within 3 s');
          }

          const [row] = await prisma.$queryRaw<Array<{ blocked: number }>>`
            SELECT count(*)::int AS blocked FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`;
          blocked = row.blocked;
        }
      }, { timeout: 10_000 });
    } finally {

      await Promise.allSettled(requests);
    }

    return requests[0];
  }


  const allLinks = async () => JSON.stringify(await prisma.taskExternalLink.findMany({ orderBy: { id: 'asc' } }));
  const taskRow = async (id: string) => JSON.stringify(await prisma.task.findUnique({ where: { id } }));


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

    fake = createServer((_req, res) => {
      fakeHits += 1;
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.end('{}');
    });
    await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
    fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;

    process.env.DATABASE_URL = DB_URL;
    process.env.AUTH_ACCESS_HOST = AUTH_HOST;
    process.env.AUTH_ACCESS_PORT = AUTH_PORT;
    process.env.REDIS_HOST = '127.0.0.1';
    process.env.REDIS_PORT = '16379';
    process.env.GITHUB_API_URL = fakeUrl;

    const health = await originalFetch(`${AUTH_URL}/health`).catch(() => null);

    if (!health?.ok) {
      throw new Error(`auth-access is not running on ${AUTH_URL} (start it from this checkout against the test DB)`);
    }

    prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });
    await cleanAll();

    assertGithubDistIsFresh();

    // Imported after the env is set: PrismaModule builds its client at import time.
    const { Test } = await import('@nestjs/testing');
    const { FastifyAdapter } = await import('@nestjs/platform-fastify');
    const { PrismaModule } = await import('../dist/prisma.module');
    const { CommonModule } = await import('../dist/common/common.module');
    const { ProjectsModule } = await import('../dist/modules/projects/projects.module');
    const { ProjectRepositoriesModule } = await import('../dist/modules/projects/repositories/project-repositories.module');
    const { PhasesModule } = await import('../dist/modules/phases/phases.module');
    const { TasksModule } = await import('../dist/modules/tasks/tasks.module');
    const { TaskLinksModule } = await import('../dist/modules/github/task-links/task-links.module');
    const { configureApp } = await import('../dist/configure-app');

    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, CommonModule, ProjectsModule, ProjectRepositoriesModule, PhasesModule, TasksModule, TaskLinksModule],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    const w = await registerAndLogin(USER_W);
    const r = await registerAndLogin(USER_R);
    const n = await registerAndLogin(USER_N);
    const o = await registerAndLogin(USER_O);
    tokenW = w.token;
    tokenR = r.token;
    tokenN = n.token;
    tokenO = o.token;
    userR = r.userId;

    projectX = (await created<{ id: string }>(await call(tokenW, 'POST', '/projects', {
      name: 'Task links X', slug: SLUG_X, ownerTeamId: w.teamId,
    }))).id;
    projectY = (await created<{ id: string }>(await call(tokenO, 'POST', '/projects', {
      name: 'Task links Y', slug: SLUG_Y, ownerTeamId: o.teamId,
    }))).id;
    await prisma.projectGrant.create({
      data: { projectId: projectX, subjectType: 'user', subjectId: userR, grantType: 'project.read' },
    });

    phaseX = (await created<{ id: string }>(await call(tokenW, 'POST', '/phases', { projectId: projectX, title: 'Phase X' }))).id;
    phaseY = (await created<{ id: string }>(await call(tokenO, 'POST', '/phases', { projectId: projectY, title: 'Phase Y' }))).id;
    taskX = await newTask(tokenW, projectX, phaseX, 'Task of X');
    taskY = await newTask(tokenO, projectY, phaseY, 'Task of Y');

    repoX = (await prisma.codeRepository.create({
      data: { projectId: projectX, name: 'widgets', repoUrl: 'https://github.com/acme/widgets.git', provider: 'github' },
    })).id;
    repoX2 = (await prisma.codeRepository.create({
      data: { projectId: projectX, name: 'gadgets', repoUrl: 'https://github.com/acme/gadgets', provider: 'github' },
    })).id;
    repoNoGithub = (await prisma.codeRepository.create({
      data: { projectId: projectX, name: 'elsewhere', repoUrl: 'https://gitlab.com/acme/elsewhere', provider: 'gitlab' },
    })).id;
    repoY = (await prisma.codeRepository.create({
      data: { projectId: projectY, name: 'secret-y', repoUrl: 'https://github.com/other/secret-y', provider: 'github' },
    })).id;

    // From here on, every outbound fetch of the app (this process) is recorded.
    globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      outbound.push(typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url);
      return originalFetch(input, init);
    }) as typeof fetch;
  }, 90_000);


  afterAll(async () => {

    globalThis.fetch = originalFetch;
    await app?.close();
    await new Promise<void>((resolve) => (fake ? fake.close(() => resolve()) : resolve()));

    if (prisma) {
      await cleanAll();
      await prisma.$disconnect();
    }
  }, 60_000);


  it('creates, lists and deletes a link; the URL is derived and the .git suffix is dropped', async () => {

    const res = await call(tokenW, 'POST', linksUrl(projectX, taskX), link(repoX, 12, 'issue'));
    const first = await created<LinkView>(res);

    expect(first).toMatchObject({
      taskId: taskX, repositoryId: repoX, repositoryName: 'widgets', owner: 'acme', repo: 'widgets',
      kind: 'issue', number: 12, url: 'https://github.com/acme/widgets/issues/12',
    });

    const pr = await created<LinkView>(await call(tokenW, 'POST', linksUrl(projectX, taskX), link(repoX2, 7, 'pull_request')));
    expect(pr.url).toBe('https://github.com/acme/gadgets/pull/7');

    const stored = await prisma.taskExternalLink.findUniqueOrThrow({ where: { id: first.id } });
    expect(stored.projectId).toBe(projectX);
    expect(stored.createdByUserId).not.toBeNull();
    expect(Object.keys(stored).sort()).toEqual(
      ['createdAt', 'createdByUserId', 'id', 'kind', 'number', 'projectId', 'repositoryId', 'taskId'],
    );

    const list = await call(tokenW, 'GET', `/projects/${projectX}/task-links`);
    expect(list.statusCode, list.body).toBe(200);
    const items = JSON.parse(list.body) as LinkView[];
    expect(items.map((i) => i.id)).toEqual([first.id, pr.id]);
    expect(Object.keys(items[0]).sort()).toEqual(
      ['createdAt', 'id', 'kind', 'number', 'owner', 'repo', 'repositoryId', 'repositoryName', 'taskId', 'url'],
    );

    const del = await call(tokenW, 'DELETE', `${linksUrl(projectX, taskX)}/${first.id}`);
    expect(del.statusCode, del.body).toBe(204);
    await call(tokenW, 'DELETE', `${linksUrl(projectX, taskX)}/${pr.id}`);
    expect(await prisma.taskExternalLink.count({ where: { taskId: taskX } })).toBe(0);
  });


  it('linking and unlinking never change the task row', async () => {

    const before = await taskRow(taskX);
    const made = await created<LinkView>(await call(tokenW, 'POST', linksUrl(projectX, taskX), link(repoX, 31)));
    expect(await taskRow(taskX)).toBe(before);

    expect((await call(tokenW, 'DELETE', `${linksUrl(projectX, taskX)}/${made.id}`)).statusCode).toBe(204);
    expect(await taskRow(taskX)).toBe(before);
  });


  describe('input and error statuses', () => {

    const badNumbers: Array<[string, unknown]> = [
      ['"12"', '12'], ['true', true], ['1.5', 1.5], ['0', 0], ['-1', -1], ['2147483648', 2147483648], ['null', null],
    ];

    for (const [label, value] of badNumbers) {
      it(`number ${label} -> 400, nothing written`, async () => {

        const before = await allLinks();
        const res = await call(tokenW, 'POST', linksUrl(projectX, taskX), { repositoryId: repoX, kind: 'issue', number: value });

        expect(res.statusCode, res.body).toBe(400);
        expect(await allLinks()).toBe(before);
      });
    }

    it('number missing -> 400', async () => {

      const res = await call(tokenW, 'POST', linksUrl(projectX, taskX), { repositoryId: repoX, kind: 'issue' });
      expect(res.statusCode, res.body).toBe(400);
    });

    it('kind other than issue / pull_request -> 400', async () => {

      for (const kind of ['pull', 'ISSUE', '', 1]) {
        const res = await call(tokenW, 'POST', linksUrl(projectX, taskX), { repositoryId: repoX, kind, number: 1 });
        expect(res.statusCode, `${String(kind)}: ${res.body}`).toBe(400);
      }
    });

    it('a client-supplied url or extra field -> 400', async () => {

      const res = await call(tokenW, 'POST', linksUrl(projectX, taskX), { ...link(repoX, 1), url: 'https://evil.example/x' });
      expect(res.statusCode, res.body).toBe(400);
    });

    it('number 12 and 2147483647 -> 201', async () => {

      const a = await call(tokenW, 'POST', linksUrl(projectX, taskX), link(repoX, 12));
      const b = await call(tokenW, 'POST', linksUrl(projectX, taskX), link(repoX, 2147483647));
      expect(a.statusCode, a.body).toBe(201);
      expect(b.statusCode, b.body).toBe(201);
      await prisma.taskExternalLink.deleteMany({ where: { taskId: taskX } });
    });

    it('a task of another project -> 404', async () => {

      const before = await allLinks();
      const res = await call(tokenW, 'POST', linksUrl(projectX, taskY), link(repoX, 1));
      expect(res.statusCode, res.body).toBe(404);
      expect(await allLinks()).toBe(before);
    });

    it('a repository of another project -> 404', async () => {

      const before = await allLinks();
      const res = await call(tokenW, 'POST', linksUrl(projectX, taskX), link(repoY, 1));
      expect(res.statusCode, res.body).toBe(404);
      expect(await allLinks()).toBe(before);
    });

    it('both a task and a repository of another project -> 404', async () => {

      const before = await allLinks();
      const res = await call(tokenW, 'POST', linksUrl(projectX, taskY), link(repoY, 1));
      expect(res.statusCode, res.body).toBe(404);
      expect(await allLinks()).toBe(before);
    });

    it('an unknown task or repository -> 404', async () => {

      expect((await call(tokenW, 'POST', linksUrl(projectX, 'no-such-task'), link(repoX, 1))).statusCode).toBe(404);
      expect((await call(tokenW, 'POST', linksUrl(projectX, taskX), link('no-such-repo', 1))).statusCode).toBe(404);
    });

    it('a repository without a github.com URL -> 400 with the message', async () => {

      const res = await call(tokenW, 'POST', linksUrl(projectX, taskX), link(repoNoGithub, 1));
      expect(res.statusCode, res.body).toBe(400);
      expect(body(res).message).toBe(NO_GITHUB);
    });

    it('a duplicate -> 409 with the message; same number with another kind is fine', async () => {

      await created(await call(tokenW, 'POST', linksUrl(projectX, taskX), link(repoX, 50, 'issue')));
      const dup = await call(tokenW, 'POST', linksUrl(projectX, taskX), link(repoX, 50, 'issue'));
      expect(dup.statusCode, dup.body).toBe(409);
      expect(body(dup).message).toBe(DUPLICATE);

      expect((await call(tokenW, 'POST', linksUrl(projectX, taskX), link(repoX, 50, 'pull_request'))).statusCode).toBe(201);
      await prisma.taskExternalLink.deleteMany({ where: { taskId: taskX } });
    });

    it('the same issue through a second row of the same GitHub repository -> 409', async () => {

      const task = await newTask(tokenW, projectX, phaseX, 'Twin repository task');
      const twin = await newRepo('widgets-twin', 'https://github.com/Acme/Widgets.git');
      await created(await call(tokenW, 'POST', linksUrl(projectX, task), link(repoX, 50)));

      const dup = await call(tokenW, 'POST', linksUrl(projectX, task), link(twin, 50));
      expect(dup.statusCode, dup.body).toBe(409);
      expect(body(dup).message).toBe(DUPLICATE);
      expect(await prisma.taskExternalLink.count({ where: { taskId: task } })).toBe(1);
    });

    it('the 21st link -> 409 with the message, 20 rows stay', async () => {

      const task = await newTask(tokenW, projectX, phaseX, 'Cap task');
      await prisma.taskExternalLink.createMany({
        data: Array.from({ length: 20 }, (_, i) => ({ taskId: task, projectId: projectX, repositoryId: repoX, kind: 'issue', number: i + 1 })),
      });

      const res = await call(tokenW, 'POST', linksUrl(projectX, task), link(repoX, 21));
      expect(res.statusCode, res.body).toBe(409);
      expect(body(res).message).toBe(CAP);
      expect(await prisma.taskExternalLink.count({ where: { taskId: task } })).toBe(20);
    });

    it('DELETE of a link of another task or project -> 404, row kept', async () => {

      const otherTask = await newTask(tokenW, projectX, phaseX, 'Other task');
      const made = await created<LinkView>(await call(tokenW, 'POST', linksUrl(projectX, taskX), link(repoX, 61)));

      expect((await call(tokenW, 'DELETE', `${linksUrl(projectX, otherTask)}/${made.id}`)).statusCode).toBe(404);
      expect((await call(tokenW, 'DELETE', `${linksUrl(projectX, taskX)}/no-such-link`)).statusCode).toBe(404);
      expect(await prisma.taskExternalLink.count({ where: { id: made.id } })).toBe(1);

      expect((await call(tokenW, 'DELETE', `${linksUrl(projectX, taskX)}/${made.id}`)).statusCode).toBe(204);
    });
  });


  describe('concurrency', () => {

    it('two parallel POSTs on a task with 19 links -> one 201, one 409, 20 rows', async () => {

      const task = await newTask(tokenW, projectX, phaseX, 'Race cap task');
      await prisma.taskExternalLink.createMany({
        data: Array.from({ length: 19 }, (_, i) => ({ taskId: task, projectId: projectX, repositoryId: repoX, kind: 'issue', number: i + 1 })),
      });

      const results = await Promise.all([
        call(tokenW, 'POST', linksUrl(projectX, task), link(repoX, 101)),
        call(tokenW, 'POST', linksUrl(projectX, task), link(repoX, 102)),
      ]);

      expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
      expect(await prisma.taskExternalLink.count({ where: { taskId: task } })).toBe(20);
    });

    it('two parallel identical POSTs -> one 201, one 409, one row', async () => {

      const task = await newTask(tokenW, projectX, phaseX, 'Race dup task');
      const results = await Promise.all([
        call(tokenW, 'POST', linksUrl(projectX, task), link(repoX, 5)),
        call(tokenW, 'POST', linksUrl(projectX, task), link(repoX, 5)),
      ]);

      expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
      expect(await prisma.taskExternalLink.count({ where: { taskId: task } })).toBe(1);
    });

    it('two parallel POSTs of one issue through two rows of the same GitHub repository -> one 201, one 409, one row', async () => {

      const task = await newTask(tokenW, projectX, phaseX, 'Race twin task');
      const twin = await newRepo('widgets-race-twin', 'https://github.com/ACME/widgets');
      const results = await Promise.all([
        call(tokenW, 'POST', linksUrl(projectX, task), link(repoX, 6)),
        call(tokenW, 'POST', linksUrl(projectX, task), link(twin, 6)),
      ]);

      expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
      expect(await prisma.taskExternalLink.count({ where: { taskId: task } })).toBe(1);
    });

    it('ten parallel POSTs on a task with 15 links -> five 201, five 409, 20 rows', async () => {

      const task = await newTask(tokenW, projectX, phaseX, 'Race ten task');
      await prisma.taskExternalLink.createMany({
        data: Array.from({ length: 15 }, (_, i) => ({ taskId: task, projectId: projectX, repositoryId: repoX, kind: 'issue', number: i + 1 })),
      });

      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) => call(tokenW, 'POST', linksUrl(projectX, task), link(repoX, 201 + i))),
      );

      expect(results.map((r) => r.statusCode).sort()).toEqual([...Array(5).fill(201), ...Array(5).fill(409)]);
      expect(await prisma.taskExternalLink.count({ where: { taskId: task } })).toBe(20);
    });

    it('a repository deleted while the POST waits -> 404, no row', async () => {

      const task = await newTask(tokenW, projectX, phaseX, 'Race delete repository task');
      const repo = await newRepo('vanishing', 'https://github.com/acme/vanishing');
      const res = await postWhileHeld(linksUrl(projectX, task), link(repo, 1), (tx) => tx.codeRepository.delete({ where: { id: repo } }));

      expect(res.statusCode, res.body).toBe(404);
      expect(await prisma.taskExternalLink.count({ where: { taskId: task } })).toBe(0);
    });

    it('a repository URL changed to a non-github one while the POST waits -> 400, no row', async () => {

      const task = await newTask(tokenW, projectX, phaseX, 'Race change repository task');
      const repo = await newRepo('leaving', 'https://github.com/acme/leaving');
      const res = await postWhileHeld(linksUrl(projectX, task), link(repo, 1), (tx) => tx.codeRepository.update({
        where: { id: repo }, data: { repoUrl: 'https://gitlab.com/acme/leaving' },
      }));

      expect(res.statusCode, res.body).toBe(400);
      expect(body(res).message).toBe(NO_GITHUB);
      expect(await prisma.taskExternalLink.count({ where: { taskId: task } })).toBe(0);
    });
  });


  describe('authorization', () => {

    it('a read-only user can list but not create or delete', async () => {

      const made = await created<LinkView>(await call(tokenW, 'POST', linksUrl(projectX, taskX), link(repoX, 71)));
      const before = await allLinks();

      const list = await call(tokenR, 'GET', `/projects/${projectX}/task-links`);
      expect(list.statusCode, list.body).toBe(200);
      expect((JSON.parse(list.body) as LinkView[]).some((l) => l.id === made.id)).toBe(true);

      expect((await call(tokenR, 'POST', linksUrl(projectX, taskX), link(repoX, 72))).statusCode).toBe(403);
      expect((await call(tokenR, 'DELETE', `${linksUrl(projectX, taskX)}/${made.id}`)).statusCode).toBe(403);
      expect(await allLinks()).toBe(before);

      await call(tokenW, 'DELETE', `${linksUrl(projectX, taskX)}/${made.id}`);
    });

    it('a user without a grant gets the same status and message for an existing and a missing project', async () => {

      const missing = 'no-such-project-id';
      const requests: Array<[string, string, unknown]> = [
        ['GET', `/projects/${projectX}/task-links`, undefined],
        ['POST', linksUrl(projectX, taskX), link(repoX, 1)],
        ['DELETE', `${linksUrl(projectX, taskX)}/some-link`, undefined],
      ];

      for (const [method, url, payload] of requests) {
        const real = await call(tokenN, method as 'GET', url, payload);
        const ghost = await call(tokenN, method as 'GET', url.replace(projectX, missing), payload);

        expect(real.statusCode, real.body).toBe(403);
        expect(ghost.statusCode, ghost.body).toBe(real.statusCode);
        expect(body(ghost).message).toBe(body(real).message);
      }
    });

    it('the list of X never contains the links or repository names of Y', async () => {

      const linkOfX = await created<LinkView>(await call(tokenW, 'POST', linksUrl(projectX, taskX), link(repoX, 73)));
      const linkOfY = (await prisma.taskExternalLink.create({
        data: { taskId: taskY, projectId: projectY, repositoryId: repoY, kind: 'issue', number: 10 },
      })).id;

      const list = await call(tokenW, 'GET', `/projects/${projectX}/task-links`);
      expect(list.statusCode, list.body).toBe(200);
      expect(list.body).toContain(linkOfX.id);

      for (const foreign of [linkOfY, taskY, repoY, 'secret-y']) {
        expect(list.body).not.toContain(foreign);
      }

      await prisma.taskExternalLink.deleteMany({ where: { id: { in: [linkOfX.id, linkOfY] } } });
    });

    it('cross-project smoke: a grant on X only cannot reach Y with a projectId in the query or body', async () => {

      const linkOfY = (await prisma.taskExternalLink.create({
        data: { taskId: taskY, projectId: projectY, repositoryId: repoY, kind: 'issue', number: 9 },
      })).id;
      const before = await allLinks();

      const attacks: Array<[string, 'GET' | 'POST' | 'DELETE', string, unknown, number]> = [
        ['GET ?projectId=X', 'GET', `/projects/${projectY}/task-links?projectId=${projectX}`, undefined, 400],
        ['GET ?projectId=', 'GET', `/projects/${projectY}/task-links?projectId=`, undefined, 400],
        ['POST body projectId=X', 'POST', linksUrl(projectY, taskY), { projectId: projectX, ...link(repoY, 3) }, 400],
        ['POST ?projectId=X', 'POST', `${linksUrl(projectY, taskY)}?projectId=${projectX}`, link(repoY, 3), 400],
        ['DELETE ?projectId=X', 'DELETE', `${linksUrl(projectY, taskY)}/${linkOfY}?projectId=${projectX}`, undefined, 400],
        ['DELETE X path with a link of Y', 'DELETE', `${linksUrl(projectX, taskX)}/${linkOfY}`, undefined, 404],
        ['DELETE X path, task of Y, link of Y', 'DELETE', `${linksUrl(projectX, taskY)}/${linkOfY}`, undefined, 404],
        ['control: GET Y without query', 'GET', `/projects/${projectY}/task-links`, undefined, 403],
        ['control: POST Y', 'POST', linksUrl(projectY, taskY), link(repoY, 3), 403],
      ];

      for (const [name, method, url, payload, status] of attacks) {
        const res = await call(tokenW, method, url, payload);

        expect(res.statusCode, `${name}: ${res.body}`).toBe(status);
        expect(res.body.includes('secret-y'), name).toBe(false);
        expect(await allLinks(), name).toBe(before);
      }
    });
  });


  describe('data lifecycle', () => {

    it('a repository whose URL is no longer a github.com URL lists its links with url null', async () => {

      const repo = (await prisma.codeRepository.create({
        data: { projectId: projectX, name: 'moving', repoUrl: 'https://github.com/acme/moving', provider: 'github' },
      })).id;
      const task = await newTask(tokenW, projectX, phaseX, 'URL change task');
      const made = await created<LinkView>(await call(tokenW, 'POST', linksUrl(projectX, task), link(repo, 3)));
      expect(made.url).toBe('https://github.com/acme/moving/issues/3');

      await prisma.codeRepository.update({ where: { id: repo }, data: { repoUrl: 'https://example.com/acme/moving' } });

      const list = await call(tokenW, 'GET', `/projects/${projectX}/task-links`);
      const item = (JSON.parse(list.body) as LinkView[]).find((l) => l.id === made.id);
      expect(item).toMatchObject({ owner: null, repo: null, url: null, repositoryName: 'moving', number: 3 });
    });

    it('deleting the task or the repository removes its links', async () => {

      const repo = (await prisma.codeRepository.create({
        data: { projectId: projectX, name: 'doomed', repoUrl: 'https://github.com/acme/doomed', provider: 'github' },
      })).id;
      const taskA = await newTask(tokenW, projectX, phaseX, 'Doomed task A');
      const taskB = await newTask(tokenW, projectX, phaseX, 'Doomed task B');
      await created(await call(tokenW, 'POST', linksUrl(projectX, taskA), link(repo, 1)));
      await created(await call(tokenW, 'POST', linksUrl(projectX, taskA), link(repoX, 2)));
      await created(await call(tokenW, 'POST', linksUrl(projectX, taskB), link(repo, 3)));

      await prisma.task.delete({ where: { id: taskA } });
      expect(await prisma.taskExternalLink.count({ where: { taskId: taskA } })).toBe(0);
      expect(await prisma.taskExternalLink.count({ where: { taskId: taskB } })).toBe(1);

      await prisma.codeRepository.delete({ where: { id: repo } });
      expect(await prisma.taskExternalLink.count({ where: { taskId: taskB } })).toBe(0);
    });

    it('the portable export is identical with and without links', async () => {

      await prisma.taskExternalLink.deleteMany({ where: { projectId: projectX } });

      const exportDoc = async () => {
        const res = await call(tokenW, 'GET', `/projects/${projectX}/export`);
        expect(res.statusCode, res.body).toBe(200);
        const doc = JSON.parse(res.body) as Record<string, unknown>;
        delete doc.exportedAt;
        return JSON.stringify(doc);
      };

      const without = await exportDoc();
      await created(await call(tokenW, 'POST', linksUrl(projectX, taskX), link(repoX, 81)));
      await created(await call(tokenW, 'POST', linksUrl(projectX, taskX), link(repoX2, 82, 'pull_request')));
      const withLinks = await exportDoc();

      expect(withLinks).toBe(without);
      expect(withLinks.includes('github.com')).toBe(false);
      await prisma.taskExternalLink.deleteMany({ where: { projectId: projectX } });
    });
  });


  it('made no request to GitHub, and only auth-access was called from the app process', async () => {

    expect(fakeHits).toBe(0);
    expect(outbound.length).toBeGreaterThan(0);
    expect(outbound.filter((url) => !url.startsWith(`${AUTH_URL}/`))).toEqual([]);

    // Positive control: the recorder does count a request that does reach it.
    const res = await originalFetch(`${fakeUrl}/control`);
    expect(res.status).toBe(200);
    expect(fakeHits).toBe(1);
  });
});
