import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient } from '@roadboard/database';


// Real-Postgres check of the grant guard's project resolution: a projectId in the query or body
// must be a non-empty string and must match the path project / the project of a bare :id.
// Needs auth-access of this checkout on 127.0.0.1:13002.
// Run: PORTABLE_TEST_DATABASE_URL=... vitest run --config test/vitest.config.ts test/grant-guard-project-id.spec.ts
const DB_URL = process.env.PORTABLE_TEST_DATABASE_URL;
const AUTH_HOST = '127.0.0.1';
const AUTH_PORT = '13002';
const AUTH_URL = `http://${AUTH_HOST}:${AUTH_PORT}`;

const PASSWORD = 'grant-guard-spec-pw';
const USER_U = 'grant-guard-u';
const USER_O = 'grant-guard-o';
const USERNAMES = [USER_U, USER_O];
const SLUG_X = 'grant-guard-project-x';
const SLUG_Y = 'grant-guard-project-y';
const COLLIDING_SLUGS = ['grant-guard-collide-task', 'grant-guard-collide-phase', 'grant-guard-collide-memory'];
const BAD_SHAPE = 'projectId must be a non-empty string.';
const MISMATCH = 'projectId does not match the resource.';


describe.skipIf(!DB_URL)('grant guard: projectId must match the resource (real Postgres)', () => {

  let app: NestFastifyApplication;
  let prisma: PrismaClient;
  let tokenU = '';
  let tokenO = '';
  let projectX = '';
  let projectY = '';
  let phaseOfY = '';
  let taskOfY = '';
  let entryOfY = '';
  let repoOfY = '';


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


  async function call(token: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {

    const headers: Record<string, string> = { authorization: `Bearer ${token}` };

    if (payload !== undefined) {
      headers['content-type'] = 'application/json';
    }

    return app.inject({
      method,
      url,
      headers,
      payload: payload === undefined ? undefined : JSON.stringify(payload),
    });
  }


  async function created<T>(res: Awaited<ReturnType<typeof call>>): Promise<T> {

    expect(res.statusCode, res.body).toBe(201);
    return JSON.parse(res.body) as T;
  }


  // Every row of Y the attacks could touch, serialised for a byte-for-byte comparison.
  async function snapshotY(): Promise<string> {

    return JSON.stringify({
      project: await prisma.project.findUnique({ where: { id: projectY } }),
      phases: await prisma.phase.findMany({ where: { id: phaseOfY } }),
      tasks: await prisma.task.findMany({ where: { id: taskOfY } }),
      memory: await prisma.memoryEntry.findMany({ where: { id: entryOfY } }),
      repos: await prisma.codeRepository.findMany({ where: { projectId: projectY }, orderBy: { id: 'asc' } }),
      repo: await prisma.codeRepository.findUnique({ where: { id: repoOfY } }),
      phasesOfY: await prisma.phase.count({ where: { projectId: projectY } }),
      memoryOfY: await prisma.memoryEntry.count({ where: { projectId: projectY } }),
    });
  }


  async function cleanAll(): Promise<void> {

    const users = await prisma.user.findMany({ where: { username: { in: USERNAMES } }, select: { id: true } });
    const userIds = users.map((u) => u.id);
    const teams = await prisma.team.findMany({ where: { slug: { in: USERNAMES } }, select: { id: true } });
    const teamIds = teams.map((t) => t.id);
    const projects = await prisma.project.findMany({
      where: {
        OR: [{ ownerTeamId: { in: teamIds } }, { ownerUserId: { in: userIds } }, { slug: { in: [SLUG_X, SLUG_Y, ...COLLIDING_SLUGS] } }],
      },
      select: { id: true },
    });
    const projectIds = projects.map((p) => p.id);

    await prisma.task.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.phase.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.memoryEntry.deleteMany({ where: { projectId: { in: projectIds } } });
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


  async function registerAndLogin(username: string): Promise<{ token: string; teamId: string }> {

    await authPost('/auth/register', {
      username,
      displayName: username,
      email: `${username}@example.invalid`,
      password: PASSWORD,
      seedDemoProject: false,
    });
    const login = await authPost<{ token: string }>('/auth/login', { username, password: PASSWORD });
    const team = await prisma.team.findUniqueOrThrow({ where: { slug: username } });

    return { token: login.token, teamId: team.id };
  }


  beforeAll(async () => {

    process.env.DATABASE_URL = DB_URL;
    process.env.AUTH_ACCESS_HOST = AUTH_HOST;
    process.env.AUTH_ACCESS_PORT = AUTH_PORT;
    process.env.REDIS_HOST = '127.0.0.1';
    process.env.REDIS_PORT = '16379';

    const health = await fetch(`${AUTH_URL}/health`).catch(() => null);

    if (!health?.ok) {
      throw new Error(`auth-access is not running on ${AUTH_URL} (start it from this checkout against the test DB)`);
    }

    prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });
    await cleanAll();

    // Imported after the env is set: PrismaModule builds its client at import time.
    const { Test } = await import('@nestjs/testing');
    const { FastifyAdapter } = await import('@nestjs/platform-fastify');
    const { PrismaModule } = await import('../src/prisma.module');
    const { CommonModule } = await import('../src/common/common.module');
    const { ProjectsModule } = await import('../src/modules/projects/projects.module');
    const { ProjectRepositoriesModule } = await import('../src/modules/projects/repositories/project-repositories.module');
    const { PhasesModule } = await import('../src/modules/phases/phases.module');
    const { TasksModule } = await import('../src/modules/tasks/tasks.module');
    const { MemoryModule } = await import('../src/modules/memory/memory.module');
    const { configureApp } = await import('../src/configure-app');

    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, CommonModule, ProjectsModule, ProjectRepositoriesModule, PhasesModule, TasksModule, MemoryModule],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    const u = await registerAndLogin(USER_U);
    const o = await registerAndLogin(USER_O);
    tokenU = u.token;
    tokenO = o.token;

    projectX = (await created<{ id: string }>(await call(tokenU, 'POST', '/projects', {
      name: 'Grant guard X', slug: SLUG_X, ownerTeamId: u.teamId,
    }))).id;
    projectY = (await created<{ id: string }>(await call(tokenO, 'POST', '/projects', {
      name: 'Grant guard Y', slug: SLUG_Y, ownerTeamId: o.teamId,
    }))).id;

    phaseOfY = (await created<{ id: string }>(await call(tokenO, 'POST', '/phases', {
      projectId: projectY, title: 'Phase of Y',
    }))).id;
    taskOfY = (await created<{ id: string }>(await call(tokenO, 'POST', '/tasks', {
      projectId: projectY, phaseId: phaseOfY, title: 'Task of Y',
    }))).id;
    entryOfY = (await created<{ id: string }>(await call(tokenO, 'POST', '/memory', {
      projectId: projectY, type: 'done', title: 'Memory of Y',
    }))).id;
    repoOfY = (await created<{ id: string }>(await call(tokenO, 'POST', `/projects/${projectY}/repositories`, {
      provider: 'github', repoUrl: 'https://github.com/acme/grant-guard-y',
    }))).id;
  }, 60_000);


  afterAll(async () => {

    await app?.close();

    if (prisma) {
      await cleanAll();
      await prisma.$disconnect();
    }
  }, 60_000);


  type Attack = [name: string, method: 'GET' | 'PATCH' | 'DELETE', url: () => string, payload: unknown, message: string];

  const attacks: Attack[] = [
    ['GET /projects/Y/repositories?projectId=', 'GET', () => `/projects/${projectY}/repositories?projectId=`, undefined, BAD_SHAPE],
    ['GET /projects/Y/repositories?projectId=X', 'GET', () => `/projects/${projectY}/repositories?projectId=${projectX}`, undefined, MISMATCH],
    ['PATCH /projects/Y/repositories/<repoOfY>?projectId=X', 'PATCH',
      () => `/projects/${projectY}/repositories/${repoOfY}?projectId=${projectX}`, { name: 'hijacked' }, MISMATCH],
    ['DELETE /projects/Y/repositories/<repoOfY>?projectId=X', 'DELETE',
      () => `/projects/${projectY}/repositories/${repoOfY}?projectId=${projectX}`, undefined, MISMATCH],
    ['GET /tasks/<taskOfY>?projectId=X', 'GET', () => `/tasks/${taskOfY}?projectId=${projectX}`, undefined, MISMATCH],
    ['PATCH /tasks/<taskOfY>?projectId=X', 'PATCH', () => `/tasks/${taskOfY}?projectId=${projectX}`, { title: 'hijacked' }, MISMATCH],
    ['PATCH /phases/<phaseOfY> { projectId: X }', 'PATCH', () => `/phases/${phaseOfY}`, { projectId: '<X>', title: 'hijacked' }, MISMATCH],
    ['PATCH /memory/<entryOfY> { projectId: X }', 'PATCH', () => `/memory/${entryOfY}`, { projectId: '<X>', title: 'hijacked' }, MISMATCH],
    ['GET /projects/Y?projectId=X', 'GET', () => `/projects/${projectY}?projectId=${projectX}`, undefined, MISMATCH],
    ['GET /projects/Y/repositories?projectId=X&projectId=X', 'GET',
      () => `/projects/${projectY}/repositories?projectId=${projectX}&projectId=${projectX}`, undefined, BAD_SHAPE],
  ];


  for (const [name, method, url, payload, message] of attacks) {

    it(`as U: ${name} -> 400 with the guard message, Y unchanged`, async () => {

      const before = await snapshotY();
      const body = payload && typeof payload === 'object' && (payload as { projectId?: string }).projectId === '<X>'
        ? { ...(payload as object), projectId: projectX }
        : payload;
      const res = await call(tokenU, method, url(), body);

      expect(res.statusCode, res.body).toBe(400);
      expect((JSON.parse(res.body) as { message: string }).message).toBe(message);
      expect(await snapshotY()).toBe(before);
    });
  }


  it('control: as U, GET /projects/Y/repositories without a query -> 403', async () => {

    const res = await call(tokenU, 'GET', `/projects/${projectY}/repositories`);

    expect(res.statusCode, res.body).toBe(403);
  });


  it('control: as U on X, without and with a matching ?projectId=X -> 200', async () => {

    const plain = await call(tokenU, 'GET', `/projects/${projectX}/repositories`);
    const matching = await call(tokenU, 'GET', `/projects/${projectX}/repositories?projectId=${projectX}`);
    const project = await call(tokenU, 'GET', `/projects/${projectX}?projectId=${projectX}`);

    expect(plain.statusCode, plain.body).toBe(200);
    expect(matching.statusCode, matching.body).toBe(200);
    expect(project.statusCode, project.body).toBe(200);
  });


  it('control: as O on Y -> 200', async () => {

    const repos = await call(tokenO, 'GET', `/projects/${projectY}/repositories?projectId=${projectY}`);
    const task = await call(tokenO, 'GET', `/tasks/${taskOfY}?projectId=${projectY}`);
    const phase = await call(tokenO, 'PATCH', `/phases/${phaseOfY}`, { projectId: projectY, title: 'Phase of Y' });

    expect(repos.statusCode, repos.body).toBe(200);
    expect((JSON.parse(repos.body) as Array<{ id: string }>).map((r) => r.id)).toEqual([repoOfY]);
    expect(task.statusCode, task.body).toBe(200);
    expect(phase.statusCode, phase.body).toBe(200);
  });


  // Ids are client-supplied: U creates its own projects whose ids equal Y's task, phase and memory
  // entry ids. The bare :id must still resolve in the route's own table (Y), not in projects (U's).
  describe('a project id that collides with a resource id of Y', () => {

    const routes: Array<[kind: string, path: () => string]> = [
      ['task', () => `/tasks/${taskOfY}`],
      ['phase', () => `/phases/${phaseOfY}`],
      ['memory', () => `/memory/${entryOfY}`],
    ];

    beforeAll(async () => {

      const teamU = await prisma.team.findUniqueOrThrow({ where: { slug: USER_U } });
      const ids = [taskOfY, phaseOfY, entryOfY];

      for (const [index, id] of ids.entries()) {
        const res = await call(tokenU, 'POST', '/projects', {
          id, name: `Colliding ${index}`, slug: COLLIDING_SLUGS[index], ownerTeamId: teamU.id,
        });
        expect((await created<{ id: string }>(res)).id).toBe(id);
      }
    });

    for (const [kind, path] of routes) {

      it(`as U: PATCH and GET the ${kind} of Y by its id -> 403, Y unchanged`, async () => {

        const before = await snapshotY();
        const patched = await call(tokenU, 'PATCH', path(), { title: 'hijacked' });
        const read = await call(tokenU, 'GET', path());

        expect(patched.statusCode, patched.body).toBe(403);
        expect(read.statusCode, read.body).toBe(403);
        expect(await snapshotY()).toBe(before);
      });
    }
  });
});
