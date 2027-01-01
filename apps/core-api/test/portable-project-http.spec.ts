import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient } from '@roadboard/database';
import { parseDocument } from '@roadboard/portable-project';


// HTTP specs for the portable project routes. The app is the Nest testing module + the
// production `configureApp()`, driven with Fastify `inject`; the guards call the real
// auth-access of this checkout, which must already run on 127.0.0.1:13002 against the same DB.
// Run: PORTABLE_TEST_DATABASE_URL=... vitest run --config test/vitest.config.ts test/portable-project-http.spec.ts
const DB_URL = process.env.PORTABLE_TEST_DATABASE_URL;
const AUTH_HOST = '127.0.0.1';
const AUTH_PORT = '13002';
const AUTH_URL = `http://${AUTH_HOST}:${AUTH_PORT}`;
const FIXTURES = join(__dirname, '..', '..', '..', 'packages', 'portable-project', 'test', 'fixtures', 'v1');

const PASSWORD = 'portable-http-spec-pw';
const USERNAMES = ['portable-http-a', 'portable-http-b'];
const BROKEN_PROJECT_ID = 'portable-http-broken';
const KNOWN_SLUGS = ['portable-demo', 'portable-demo-copy', 'portable-demo-copy-2', 'portable-http-broken'];

// Strings of project A that must never reach user B.
const A_STRINGS = ['Portable Demo', 'portable-demo', 'CANARY-', 'Task C', 'Design', 'Café'];

const ERROR_KEYS = ['entity', 'field', 'kind', 'ref'];
const MALFORMED_KEYS = ['column', 'entity', 'field', 'kind', 'line', 'ref'];


function fixture(name: string): Buffer {

  return readFileSync(join(FIXTURES, name));
}


interface InjectResult {
  statusCode: number;
  headers: Record<string, unknown>;
  body: string;
  rawPayload: Buffer;
}


describe.skipIf(!DB_URL)('portable project HTTP routes', () => {

  let app: NestFastifyApplication;
  let prisma: PrismaClient;
  let tokenA = '';
  let tokenB = '';
  let mcpTokenA = '';
  let userA = '';
  let teamT = '';
  let projectA = '';


  async function call(
    method: 'GET' | 'POST',
    url: string,
    opts: { token?: string; contentType?: string; payload?: Buffer | string } = {},
  ): Promise<InjectResult> {

    const headers: Record<string, string> = {};

    if (opts.token) {
      headers.authorization = `Bearer ${opts.token}`;
    }

    if (opts.contentType) {
      headers['content-type'] = opts.contentType;
    }

    const res = await app.inject({ method, url, headers, payload: opts.payload });
    return { statusCode: res.statusCode, headers: res.headers, body: res.body, rawPayload: res.rawPayload };
  }


  function importCall(path: string, token: string | undefined, payload: Buffer, contentType = 'application/octet-stream') {

    return call('POST', path, { token, contentType, payload });
  }


  async function counts(): Promise<Record<string, number>> {

    const [projects, phases, tasks, decisions, memoryEntries, projectGrants, activityEvents] = await Promise.all([
      prisma.project.count(),
      prisma.phase.count(),
      prisma.task.count(),
      prisma.decision.count(),
      prisma.memoryEntry.count(),
      prisma.projectGrant.count(),
      prisma.activityEvent.count(),
    ]);

    return { projects, phases, tasks, decisions, memoryEntries, projectGrants, activityEvents };
  }


  async function authPost<T>(path: string, body: unknown, token?: string): Promise<T> {

    const res = await fetch(`${AUTH_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      throw new Error(`auth-access ${path} → ${res.status}`);
    }

    return (await res.json()) as T;
  }


  async function cleanAll(): Promise<void> {

    const users = await prisma.user.findMany({ where: { username: { in: USERNAMES } }, select: { id: true } });
    const userIds = users.map((u) => u.id);
    const teams = await prisma.team.findMany({ where: { slug: { in: USERNAMES } }, select: { id: true } });
    const teamIds = teams.map((t) => t.id);
    const projects = await prisma.project.findMany({
      where: {
        OR: [
          { ownerTeamId: { in: teamIds } },
          { ownerUserId: { in: userIds } },
          { id: BROKEN_PROJECT_ID },
          { slug: { in: KNOWN_SLUGS } },
        ],
      },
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


  // Registers through auth-access's own flow, then logs in for a real web session.
  async function registerAndLogin(username: string): Promise<{ userId: string; token: string }> {

    const reg = await authPost<{ userId: string }>('/auth/register', {
      username,
      displayName: username,
      email: `${username}@example.invalid`,
      password: PASSWORD,
      seedDemoProject: false,
    });
    const login = await authPost<{ token: string; userId: string }>('/auth/login', { username, password: PASSWORD });

    expect(login.userId).toBe(reg.userId);
    return { userId: reg.userId, token: login.token };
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
    const { configureApp } = await import('../src/configure-app');

    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, CommonModule, ProjectsModule],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    const a = await registerAndLogin(USERNAMES[0]);
    const b = await registerAndLogin(USERNAMES[1]);
    userA = a.userId;
    tokenA = a.token;
    tokenB = b.token;

    const team = await prisma.team.findUniqueOrThrow({ where: { slug: USERNAMES[0] } });
    teamT = team.id;

    const mcp = await authPost<{ token: string }>('/tokens', {
      userId: userA,
      name: 'portable-http-spec',
      scopes: ['project.read', 'project.write', 'project.admin'],
    }, tokenA);
    mcpTokenA = mcp.token;
  }, 60_000);


  afterAll(async () => {

    await app?.close();

    if (prisma) {
      await cleanAll();
      await prisma.$disconnect();
    }
  }, 60_000);


  it('positive control: an active member imports into its team → 201', async () => {

    const res = await importCall(`/projects/import?teamId=${teamT}`, tokenA, fixture('export_full.roadboard.json'));

    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body) as { id: string; name: string; slug: string };
    expect(body).toEqual({ id: expect.any(String), name: 'Portable Demo', slug: 'portable-demo' });
    projectA = body.id;

    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectA } });
    expect(project.ownerTeamId).toBe(teamT);
    expect(project.ownerUserId).toBe(userA);
  });


  it('positive control: import preview → 200 with the proposed copy name', async () => {

    const before = await counts();
    const res = await importCall(`/projects/import/preview?teamId=${teamT}`, tokenA, fixture('export_full.roadboard.json'));

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({
      name: 'Portable Demo',
      slug: 'portable-demo',
      proposedName: 'Portable Demo (copy)',
      proposedSlug: 'portable-demo-copy',
      includes: { decisions: true, memory: true, completionNotes: true },
      counts: { phases: 7, tasks: 7, decisions: 2, memory: 2 },
    });
    expect(await counts()).toEqual(before);
  });


  it('positive control: export preview → 200, counts only', async () => {

    const res = await call('GET', `/projects/${projectA}/export/preview`, { token: tokenA });

    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({
      name: 'Portable Demo',
      slug: 'portable-demo',
      counts: { phases: 7, tasks: 7, decisions: 2, memory: 2, completionNotes: 2 },
    });
  });


  it('positive control: export → 200 with the file headers and a valid document', async () => {

    const res = await call('GET', `/projects/${projectA}/export?decisions=true&memory=false&completionNotes=true`, {
      token: tokenA,
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(res.headers['content-disposition']).toBe('attachment; filename="portable-demo.roadboard.json"');

    const doc = parseDocument(res.rawPayload);
    expect(doc.generator).toBe('roadboard');
    expect(doc.includes).toEqual({ decisions: true, memory: false, completionNotes: true });
    expect(doc.memory).toEqual([]);
    expect(doc.decisions).toHaveLength(2);

    const minimal = await call('GET', `/projects/${projectA}/export`, { token: tokenA });
    expect(minimal.statusCode).toBe(200);
    expect(parseDocument(minimal.rawPayload).includes).toEqual({ decisions: false, memory: false, completionNotes: false });
  });


  it('a user without project.read on A → 403 on export and export preview, none of A\'s strings', async () => {

    for (const url of [`/projects/${projectA}/export?decisions=true&memory=true&completionNotes=true`, `/projects/${projectA}/export/preview`]) {
      const res = await call('GET', url, { token: tokenB });

      expect([403, 404]).toContain(res.statusCode);

      for (const s of A_STRINGS) {
        expect(res.body.includes(s), `${s} in ${url}`).toBe(false);
      }
    }
  });


  it('a user who is not an active member of T → 403 on import preview and import, no write', async () => {

    const before = await counts();

    for (const path of ['/projects/import/preview', '/projects/import']) {
      const res = await importCall(`${path}?teamId=${teamT}`, tokenB, fixture('export_full.roadboard.json'));

      expect(res.statusCode).toBe(403);
    }

    expect(await counts()).toEqual(before);
  });


  it('unauthenticated → 401 on all four routes', async () => {

    const before = await counts();

    expect((await call('GET', `/projects/${projectA}/export/preview`)).statusCode).toBe(401);
    expect((await call('GET', `/projects/${projectA}/export`)).statusCode).toBe(401);
    expect((await importCall(`/projects/import/preview?teamId=${teamT}`, undefined, fixture('export_full.roadboard.json'))).statusCode).toBe(401);
    expect((await importCall(`/projects/import?teamId=${teamT}`, undefined, fixture('export_full.roadboard.json'))).statusCode).toBe(401);
    expect(await counts()).toEqual(before);
  });


  it('MCP token → 403 on all four routes (web sessions only)', async () => {

    const before = await counts();
    const results = [
      await call('GET', `/projects/${projectA}/export/preview`, { token: mcpTokenA }),
      await call('GET', `/projects/${projectA}/export?decisions=true&memory=true&completionNotes=true`, { token: mcpTokenA }),
      await importCall(`/projects/import/preview?teamId=${teamT}`, mcpTokenA, fixture('export_full.roadboard.json')),
      await importCall(`/projects/import?teamId=${teamT}`, mcpTokenA, fixture('export_full.roadboard.json')),
    ];

    for (const res of results) {
      expect(res.statusCode).toBe(403);

      for (const s of A_STRINGS) {
        expect(res.body.includes(s)).toBe(false);
      }
    }

    expect(await counts()).toEqual(before);
  });


  it('duplicate-key fixture → 400 Malformed with exactly the portable error keys', async () => {

    const res = await importCall(`/projects/import?teamId=${teamT}`, tokenA, fixture('invalid_duplicate_key.roadboard.json'));

    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body) as { error: Record<string, unknown> };
    expect(Object.keys(body)).toEqual(['error']);
    expect(Object.keys(body.error).sort()).toEqual(MALFORMED_KEYS);
    expect(body.error).toMatchObject({ entity: 'document', ref: null, field: null, kind: 'Malformed' });
    expect(typeof body.error.line).toBe('number');
    expect(typeof body.error.column).toBe('number');
  });


  it('a 400 rule violation has exactly {error:{entity,ref,field,kind}}', async () => {

    const res = await importCall(`/projects/import/preview?teamId=${teamT}`, tokenA, fixture('invalid_bad_status.roadboard.json'));

    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body) as { error: Record<string, unknown> };
    expect(Object.keys(body)).toEqual(['error']);
    expect(Object.keys(body.error).sort()).toEqual(ERROR_KEYS);
    expect(body.error).toEqual({ entity: 'task', ref: 'task-1', field: 'status', kind: 'BadValue' });
  });


  it('a 5 242 881-byte body → 400 {document, null, file, LimitExceeded}', async () => {

    const before = await counts();
    const res = await importCall(`/projects/import?teamId=${teamT}`, tokenA, Buffer.alloc(5 * 1024 * 1024 + 1, 0x20));

    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body)).toEqual({ error: { entity: 'document', ref: null, field: 'file', kind: 'LimitExceeded' } });
    expect(await counts()).toEqual(before);
  });


  it('a body over 6 MiB → 413', async () => {

    const res = await importCall(`/projects/import?teamId=${teamT}`, tokenA, Buffer.alloc(6 * 1024 * 1024 + 1, 0x20));

    expect(res.statusCode).toBe(413);
  });


  it('application/json → 415', async () => {

    const res = await importCall(
      `/projects/import?teamId=${teamT}`,
      tokenA,
      fixture('export_full.roadboard.json'),
      'application/json',
    );

    expect(res.statusCode).toBe(415);
  });


  it('missing teamId → 400; bad flag value → 400', async () => {

    expect((await importCall('/projects/import', tokenA, fixture('export_full.roadboard.json'))).statusCode).toBe(400);
    expect((await call('GET', `/projects/${projectA}/export?decisions=yes`, { token: tokenA })).statusCode).toBe(400);
    expect((await call('GET', `/projects/${projectA}/export?memory=1`, { token: tokenA })).statusCode).toBe(400);
  });


  it('an export the builder rejects → 422 with exactly {error:{entity,ref,field,kind}}', async () => {

    await prisma.project.create({
      data: {
        id: BROKEN_PROJECT_ID, name: 'Broken', slug: BROKEN_PROJECT_ID, status: 'archived', ownerTeamId: teamT,
        ownerUserId: userA,
      },
    });
    await prisma.projectGrant.create({
      data: { projectId: BROKEN_PROJECT_ID, subjectType: 'team', subjectId: teamT, grantType: 'project.admin' },
    });

    const res = await call('GET', `/projects/${BROKEN_PROJECT_ID}/export`, { token: tokenA });

    expect(res.statusCode).toBe(422);
    const body = JSON.parse(res.body) as { error: Record<string, unknown> };
    expect(Object.keys(body)).toEqual(['error']);
    expect(Object.keys(body.error).sort()).toEqual(ERROR_KEYS);
    expect(body.error).toEqual({ entity: 'project', ref: null, field: 'status', kind: 'BadValue' });
  });
});
