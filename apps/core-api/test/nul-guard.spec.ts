import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient } from '@roadboard/database';


// Real-Postgres check of the U+0000 guard: a NUL in a JSON body must answer 400, not the 500
// Postgres/Prisma used to produce. Needs auth-access of this checkout on 127.0.0.1:13002.
// Run: PORTABLE_TEST_DATABASE_URL=... vitest run --config test/vitest.config.ts test/nul-guard.spec.ts
const DB_URL = process.env.PORTABLE_TEST_DATABASE_URL;
const AUTH_HOST = '127.0.0.1';
const AUTH_PORT = '13002';
const AUTH_URL = `http://${AUTH_HOST}:${AUTH_PORT}`;
const FIXTURES = join(__dirname, '..', '..', '..', 'packages', 'portable-project', 'test', 'fixtures', 'v1');

const PASSWORD = 'nul-guard-spec-pw';
const USERNAME = 'nul-guard-a';
const KNOWN_SLUGS = ['portable-demo'];
const CANARY = 'CANARY-NUL-RB';
const NUL = '\u0000';


describe.skipIf(!DB_URL)('U+0000 guard (real Postgres)', () => {

  let app: NestFastifyApplication;
  let prisma: PrismaClient;
  let token = '';
  let teamId = '';
  let projectId = '';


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


  async function post(url: string, payload: unknown, auth: boolean) {

    const headers: Record<string, string> = { 'content-type': 'application/json' };

    if (auth) {
      headers.authorization = `Bearer ${token}`;
    }

    return app.inject({ method: 'POST', url, headers, payload: JSON.stringify(payload) });
  }


  async function cleanAll(): Promise<void> {

    const users = await prisma.user.findMany({ where: { username: USERNAME }, select: { id: true } });
    const userIds = users.map((u) => u.id);
    const teams = await prisma.team.findMany({ where: { slug: USERNAME }, select: { id: true } });
    const teamIds = teams.map((t) => t.id);
    const projects = await prisma.project.findMany({
      where: { OR: [{ ownerTeamId: { in: teamIds } }, { ownerUserId: { in: userIds } }, { slug: { in: KNOWN_SLUGS } }] },
      select: { id: true },
    });
    const projectIds = projects.map((p) => p.id);

    await prisma.task.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.phase.deleteMany({ where: { projectId: { in: projectIds } } });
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
    const { PhasesModule } = await import('../src/modules/phases/phases.module');
    const { configureApp } = await import('../src/configure-app');

    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, CommonModule, ProjectsModule, PhasesModule],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    await authPost('/auth/register', {
      username: USERNAME,
      displayName: USERNAME,
      email: `${USERNAME}@example.invalid`,
      password: PASSWORD,
      seedDemoProject: false,
    });
    const login = await authPost<{ token: string }>('/auth/login', { username: USERNAME, password: PASSWORD });
    token = login.token;

    const team = await prisma.team.findUniqueOrThrow({ where: { slug: USERNAME } });
    teamId = team.id;

    const imported = await app.inject({
      method: 'POST',
      url: `/projects/import?teamId=${teamId}`,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' },
      payload: readFileSync(join(FIXTURES, 'export_full.roadboard.json')),
    });

    expect(imported.statusCode).toBe(201);
    projectId = (JSON.parse(imported.body) as { id: string }).id;
  }, 60_000);


  afterAll(async () => {

    await app?.close();

    if (prisma) {
      await cleanAll();
      await prisma.$disconnect();
    }
  }, 60_000);


  it('POST /phases with U+0000 in the title -> 400, no row written, canary not echoed', async () => {

    const before = await prisma.phase.count({ where: { projectId } });
    const res = await post('/phases', { projectId, title: `${CANARY}${NUL}x` }, true);

    expect(res.statusCode, res.body).toBe(400);
    const body = JSON.parse(res.body) as { message: string; details: { field: string } };
    expect(body.details.field).toBe('body.title');
    expect(res.body.includes(CANARY)).toBe(false);
    expect(await prisma.phase.count({ where: { projectId } })).toBe(before);
  });


  it('positive control: the same request without U+0000 -> 201', async () => {

    const before = await prisma.phase.count({ where: { projectId } });
    const res = await post('/phases', { projectId, title: 'nul-guard control phase' }, true);

    expect(res.statusCode, res.body).toBe(201);
    expect(await prisma.phase.count({ where: { projectId } })).toBe(before + 1);
  });


  it('unauthenticated POST /phases with U+0000 -> 400 (guard runs before auth)', async () => {

    const res = await post('/phases', { projectId, title: `${CANARY}${NUL}x` }, false);

    expect(res.statusCode, res.body).toBe(400);
    expect(res.body.includes(CANARY)).toBe(false);
  });


  it('control: the same unauthenticated request without U+0000 -> 401', async () => {

    const res = await post('/phases', { projectId, title: 'no nul' }, false);

    expect(res.statusCode, res.body).toBe(401);
  });


  it('portable import with a NUL in a task title keeps its contract error', async () => {

    const res = await app.inject({
      method: 'POST',
      url: `/projects/import?teamId=${teamId}`,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' },
      payload: readFileSync(join(FIXTURES, 'invalid_nul_in_task_title.roadboard.json')),
    });

    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: { entity: 'task', ref: 'task-1', field: 'title', kind: 'BadValue' } });
  });
});
