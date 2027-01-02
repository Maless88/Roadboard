import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { PrismaClient } from '@roadboard/database';


// Real-Postgres check of task reservations: concurrency, holder rules, access and activity log.
// Needs auth-access of this checkout on 127.0.0.1:13002.
// Build first: the app is loaded from dist, because Vitest emits no parameter types and the ValidationPipe would skip the DTOs.
// Run: PORTABLE_TEST_DATABASE_URL=... vitest run --config test/vitest.config.ts test/task-reservation.spec.ts
const requireDist = createRequire(import.meta.url);
const DB_URL = process.env.PORTABLE_TEST_DATABASE_URL;
const AUTH_HOST = '127.0.0.1';
const AUTH_PORT = '13002';
const AUTH_URL = `http://${AUTH_HOST}:${AUTH_PORT}`;

const PASSWORD = 'task-reservation-spec-pw';
const USER_ADMIN = 'task-reservation-admin';
const USER_WRITER = 'task-reservation-writer';
const USER_READER = 'task-reservation-reader';
const USERNAMES = [USER_ADMIN, USER_WRITER, USER_READER];
const SLUG = 'task-reservation-project';
const OTHER_SLUG = 'task-reservation-other-project';
const LABEL = 'agent@spec';
const DAY_MS = 24 * 60 * 60 * 1000;
const FREED = {
  reservedAt: null, reservedUntil: null, reservedByLabel: null, reservedByUserId: null, reservedByTokenId: null,
};
const INVISIBLE = ['\u3164', '\ufe0f', '\u115f', '\u034f'];
const RAW_COLUMNS = /reserved_?(at|until|by)/i;


interface Reservation {
  agentLabel: string;
  tokenName: string | null;
  user: { id: string; username: string; displayName: string } | null;
  since: string;
  until: string;
}


interface Reserved {
  taskId: string;
  alreadyOwned: boolean;
  reservation: Reservation;
}


interface Conflict {
  error: string;
  message: string;
  details?: Reservation;
}


interface Target {
  id: string;
  phaseId: string;
}


interface Caller {
  id: string;
  userId: string;
  name: string;
  token: string;
}


describe.skipIf(!DB_URL)('task reservations (real Postgres)', () => {

  let app: NestFastifyApplication;
  let prisma: PrismaClient;
  let projectId = '';
  let phaseId = '';
  let otherProjectId = '';
  let otherPhaseId = '';
  let webAdmin = '';
  let webWriter = '';
  let mcpAdmin: Caller;
  let mcpWriter: Caller;
  let mcpReader: Caller;
  const secrets: string[] = [];


  async function authPost<T>(path: string, body: unknown, token?: string): Promise<T> {

    const res = await fetch(`${AUTH_URL}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      throw new Error(`auth-access ${path} -> ${res.status}`);
    }

    return (await res.json()) as T;
  }


  // Every response of this spec goes through the leak check.
  async function call(token: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {

    const headers: Record<string, string> = { authorization: `Bearer ${token}` };

    if (payload !== undefined) {
      headers['content-type'] = 'application/json';
    }

    const res = await app.inject({
      method,
      url,
      headers,
      payload: payload === undefined ? undefined : JSON.stringify(payload),
    });

    expect(res.body).not.toMatch(RAW_COLUMNS);

    for (const secret of secrets) {
      expect(res.body).not.toContain(secret);
    }

    return res;
  }


  function reserve(token: string, taskId: string, agentLabel: unknown = LABEL) {

    return call(token, 'POST', `/tasks/${taskId}/reservation`, { agentLabel });
  }


  function release(token: string, taskId: string, agentLabel: unknown = LABEL) {

    return call(token, 'DELETE', `/tasks/${taskId}/reservation`, { agentLabel });
  }


  function force(token: string, taskId: string, since: unknown) {

    return call(token, 'DELETE', `/tasks/${taskId}/reservation/force`, { since });
  }


  async function newProject(slug: string, ownerTeamId: string): Promise<[string, string]> {

    const project = await call(webAdmin, 'POST', '/projects', { name: 'Task reservation', slug, ownerTeamId });
    expect(project.statusCode, project.body).toBe(201);
    const { id } = JSON.parse(project.body) as { id: string };

    const phase = await call(webAdmin, 'POST', '/phases', { projectId: id, title: 'Phase' });
    expect(phase.statusCode, phase.body).toBe(201);

    return [id, (JSON.parse(phase.body) as { id: string }).id];
  }


  async function newTask(status = 'todo'): Promise<string> {

    const res = await call(webAdmin, 'POST', '/tasks', { projectId, phaseId, title: 'Reservation task', status });

    expect(res.statusCode, res.body).toBe(201);
    const task = JSON.parse(res.body) as { id: string; reservation: unknown };
    expect(task.reservation).toBeNull();

    return task.id;
  }


  async function reserved(token: string, taskId: string, agentLabel: string = LABEL): Promise<Reserved> {

    const res = await reserve(token, taskId, agentLabel);

    expect(res.statusCode, res.body).toBe(200);
    return JSON.parse(res.body) as Reserved;
  }


  async function readReservation(taskId: string): Promise<Reservation | null> {

    const res = await call(webAdmin, 'GET', `/tasks/${taskId}`);

    expect(res.statusCode, res.body).toBe(200);
    return (JSON.parse(res.body) as { reservation: Reservation | null }).reservation;
  }


  function expectConflict(res: Awaited<ReturnType<typeof call>>, error: string): Conflict {

    expect(res.statusCode, res.body).toBe(409);
    const body = JSON.parse(res.body) as Conflict;
    expect(body.error).toBe(error);

    return body;
  }


  async function expire(taskId: string): Promise<void> {

    await prisma.task.update({ where: { id: taskId }, data: { reservedUntil: new Date(Date.now() - 1000) } });
  }


  async function events(taskId: string) {

    return prisma.activityEvent.findMany({
      where: { targetId: taskId, eventType: { in: ['task.reserved', 'task.released', 'task.reservation_forced'] } },
      orderBy: { createdAt: 'asc' },
    });
  }


  const WRITES: Array<[string, (token: string, task: Target) => ReturnType<typeof call>]> = [
    ['PATCH of a field', (token, { id }) => call(token, 'PATCH', `/tasks/${id}`, { title: 'Changed' })],
    ['PATCH of the status', (token, { id }) => call(token, 'PATCH', `/tasks/${id}`, { status: 'in_progress' })],
    ['DELETE', (token, { id }) => call(token, 'DELETE', `/tasks/${id}`)],
    ['POST with the existing id', (token, task) => call(token, 'POST', '/tasks', { ...task, projectId, title: 'Changed' })],
  ];


  function row(id: string) {

    return prisma.task.findUniqueOrThrow({ where: { id } });
  }


  async function expectWritten(res: Awaited<ReturnType<typeof call>>, id: string, name: string): Promise<void> {

    expect([200, 201], res.body).toContain(res.statusCode);
    const task = await prisma.task.findUnique({ where: { id } });

    if (name === 'DELETE') {
      expect(task).toBeNull();
    } else {
      expect(task).toMatchObject(name === 'PATCH of the status' ? { status: 'in_progress' } : { title: 'Changed' });
    }
  }


  // Resolves once another connection waits for a lock held by `pid`.
  async function waitUntilBlockedBy(pid: number): Promise<void> {

    const deadline = Date.now() + 4000;

    while (Date.now() < deadline) {
      const waiting = await prisma.$queryRaw<unknown[]>`
        SELECT pid FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))`;

      if (waiting.length > 0) {
        return;
      }

      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    throw new Error('the request never waited for the row');
  }


  async function cleanAll(): Promise<void> {

    const users = await prisma.user.findMany({ where: { username: { in: USERNAMES } }, select: { id: true } });
    const userIds = users.map((u) => u.id);
    const teams = await prisma.team.findMany({ where: { slug: { in: USERNAMES } }, select: { id: true } });
    const teamIds = teams.map((t) => t.id);
    const projects = await prisma.project.findMany({
      where: { OR: [{ ownerTeamId: { in: teamIds } }, { ownerUserId: { in: userIds } }, { slug: { in: [SLUG, OTHER_SLUG] } }] },
      select: { id: true },
    });
    const projectIds = projects.map((p) => p.id);

    await prisma.task.deleteMany({ where: { projectId: { in: projectIds } } });
    await prisma.phase.deleteMany({ where: { projectId: { in: projectIds } } });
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


  async function registerAndLogin(username: string): Promise<{ userId: string; token: string }> {

    const { userId } = await authPost<{ userId: string }>('/auth/register', {
      username,
      displayName: username,
      email: `${username}@example.invalid`,
      password: PASSWORD,
      seedDemoProject: false,
    });
    const { token } = await authPost<{ token: string }>('/auth/login', { username, password: PASSWORD });

    return { userId, token };
  }


  async function createMcpToken(userId: string, name: string, session: string): Promise<Caller> {

    const { id, token } = await authPost<{ id: string; token: string }>('/tokens', {
      userId, name, scopes: ['project.read', 'task.write', 'project.admin'],
    }, session);

    secrets.push(id, token);
    return { id, userId, name, token };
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
    const { PrismaModule } = requireDist('../dist/prisma.module');
    const { CommonModule } = requireDist('../dist/common/common.module');
    const { ProjectsModule } = requireDist('../dist/modules/projects/projects.module');
    const { PhasesModule } = requireDist('../dist/modules/phases/phases.module');
    const { TasksModule } = requireDist('../dist/modules/tasks/tasks.module');
    const { configureApp } = requireDist('../dist/configure-app');

    const moduleRef = await Test.createTestingModule({
      imports: [PrismaModule, CommonModule, ProjectsModule, PhasesModule, TasksModule],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await configureApp(app);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    const admin = await registerAndLogin(USER_ADMIN);
    const writer = await registerAndLogin(USER_WRITER);
    const reader = await registerAndLogin(USER_READER);
    webAdmin = admin.token;
    webWriter = writer.token;

    const team = await prisma.team.findUniqueOrThrow({ where: { slug: USER_ADMIN } });
    [projectId, phaseId] = await newProject(SLUG, team.id);
    [otherProjectId, otherPhaseId] = await newProject(OTHER_SLUG, team.id);

    for (const [subjectId, grantType] of [
      [writer.userId, 'project.read'],
      [writer.userId, 'task.write'],
      [reader.userId, 'project.read'],
    ]) {
      await authPost('/grants', { projectId, subjectType: 'user', subjectId, grantType }, webAdmin);
    }

    mcpAdmin = await createMcpToken(admin.userId, 'reservation-token-admin', webAdmin);
    mcpWriter = await createMcpToken(writer.userId, 'reservation-token-writer', webWriter);
    mcpReader = await createMcpToken(reader.userId, 'reservation-token-reader', reader.token);
  }, 60_000);


  afterAll(async () => {

    await app?.close();

    if (prisma) {
      await cleanAll();
      await prisma.$disconnect();
    }
  }, 60_000);


  it('two tokens at the same time: one 200, one 409 that describes the winner (20 times)', async () => {

    for (let round = 0; round < 20; round += 1) {
      const taskId = await newTask();
      const callers = [mcpAdmin, mcpWriter];
      const results = await Promise.all(callers.map((caller) => reserve(caller.token, taskId, `${LABEL}-${caller.name}`)));

      expect(results.map((res) => res.statusCode).sort()).toEqual([200, 409]);

      const winnerIndex = results.findIndex((res) => res.statusCode === 200);
      const winner = callers[winnerIndex];
      const { reservation, alreadyOwned } = JSON.parse(results[winnerIndex].body) as Reserved;
      const conflict = expectConflict(results[1 - winnerIndex], 'TASK_RESERVED');

      expect(alreadyOwned).toBe(false);
      expect(reservation).toMatchObject({ agentLabel: `${LABEL}-${winner.name}`, tokenName: winner.name });
      expect(reservation.user?.id).toBe(winner.userId);
      expect(conflict.details).toEqual(reservation);

      for (const part of [reservation.agentLabel, winner.name, reservation.until]) {
        expect(conflict.message).toContain(part);
      }

      expect(await events(taskId)).toHaveLength(1);
    }
  }, 60_000);


  it('the same holder renews; another label on the same token is another holder', async () => {

    const taskId = await newTask();
    const first = await reserved(mcpWriter.token, taskId);
    expect(new Date(first.reservation.until).getTime() - new Date(first.reservation.since).getTime()).toBe(DAY_MS);

    expectConflict(await reserve(mcpWriter.token, taskId, 'other@spec'), 'TASK_RESERVED');

    const before = Date.now();
    const second = await reserved(mcpWriter.token, taskId, `  ${LABEL}  `);
    const until = new Date(second.reservation.until).getTime();

    expect(second.alreadyOwned).toBe(true);
    expect(second.reservation.since).toBe(first.reservation.since);
    expect(until).toBeGreaterThanOrEqual(before + DAY_MS);
    expect(until).toBeLessThanOrEqual(Date.now() + DAY_MS);
    expect(until).toBeGreaterThanOrEqual(new Date(first.reservation.until).getTime());
  });


  it('two simultaneous requests from the same holder both succeed', async () => {

    const taskId = await newTask();
    const results = await Promise.all([reserved(mcpWriter.token, taskId), reserved(mcpWriter.token, taskId)]);

    expect(results.map((r) => r.alreadyOwned).sort()).toEqual([false, true]);
    expect(results[0].reservation.since).toBe(results[1].reservation.since);
  });


  it('a duration in the body is refused', async () => {

    const taskId = await newTask();
    const res = await call(mcpWriter.token, 'POST', `/tasks/${taskId}/reservation`, { agentLabel: LABEL, hours: 48 });

    expect(res.statusCode, res.body).toBe(400);
    expect(await readReservation(taskId)).toBeNull();
  });


  it('an expired reservation reads as null, is not releasable and can be taken; its old holder cannot release the new one', async () => {

    const taskId = await newTask();
    await reserved(mcpAdmin.token, taskId);
    await expire(taskId);

    expect(await readReservation(taskId)).toBeNull();
    expectConflict(await release(mcpAdmin.token, taskId), 'TASK_NOT_RESERVED');

    const taken = await reserved(mcpWriter.token, taskId);
    expect(taken.alreadyOwned).toBe(false);
    expect(taken.reservation.tokenName).toBe(mcpWriter.name);

    expectConflict(await release(mcpAdmin.token, taskId), 'TASK_RESERVED');
    expect(await readReservation(taskId)).toEqual(taken.reservation);
  });


  it('release: another holder gets 409, the holder 204, a free task 409', async () => {

    const taskId = await newTask();
    const { reservation } = await reserved(mcpWriter.token, taskId);

    expectConflict(await release(mcpAdmin.token, taskId), 'TASK_RESERVED');
    expectConflict(await release(mcpWriter.token, taskId, 'other@spec'), 'TASK_RESERVED');
    expect(await readReservation(taskId)).toEqual(reservation);

    const released = await release(mcpWriter.token, taskId);
    expect(released.statusCode, released.body).toBe(204);
    expect(released.body).toBe('');
    expect(await prisma.task.findUniqueOrThrow({ where: { id: taskId } })).toMatchObject(FREED);

    const conflict = expectConflict(await release(mcpWriter.token, taskId), 'TASK_NOT_RESERVED');
    expect(conflict.details).toBeUndefined();
  });


  it('force: only a web admin, and only with the current since', async () => {

    const taskId = await newTask();
    const old = await reserved(mcpAdmin.token, taskId);
    await expire(taskId);
    const current = await reserved(mcpWriter.token, taskId);
    const { since } = current.reservation;

    for (const token of [mcpAdmin.token, mcpWriter.token, webWriter]) {
      expect((await force(token, taskId, since)).statusCode).toBe(403);
    }

    for (const bad of [undefined, null, 'not-a-date']) {
      expect((await force(webAdmin, taskId, bad)).statusCode).toBe(400);
    }

    const conflict = expectConflict(await force(webAdmin, taskId, old.reservation.since), 'TASK_RESERVED');
    expect(conflict.details).toEqual(current.reservation);
    expect(await readReservation(taskId)).toEqual(current.reservation);

    await reserved(mcpWriter.token, taskId);
    const forced = await force(webAdmin, taskId, since);
    expect(forced.statusCode, forced.body).toBe(204);
    expect(forced.body).toBe('');
    expect(await readReservation(taskId)).toBeNull();
    expectConflict(await force(webAdmin, taskId, since), 'TASK_NOT_RESERVED');
  });


  it('reserve and release need an MCP token with task.write', async () => {

    const taskId = await newTask();

    for (const token of [webAdmin, webWriter, mcpReader.token]) {
      expect((await reserve(token, taskId)).statusCode).toBe(403);
      expect((await release(token, taskId)).statusCode).toBe(403);
    }

    expect(await readReservation(taskId)).toBeNull();
    expect(await events(taskId)).toEqual([]);
  });


  it.each(['done', 'cancelled'])('a %s task cannot be reserved, and closing leaves nothing to release', async (status) => {

    const closed = await newTask(status);
    const conflict = expectConflict(await reserve(mcpWriter.token, closed), 'TASK_CLOSED');
    expect(conflict.details).toBeUndefined();

    const taskId = await newTask();
    await reserved(mcpWriter.token, taskId);
    const patched = await call(webAdmin, 'PATCH', `/tasks/${taskId}`, { status });
    expect(patched.statusCode, patched.body).toBe(200);
    expect((JSON.parse(patched.body) as { reservation: unknown }).reservation).toBeNull();

    expectConflict(await reserve(mcpWriter.token, taskId), 'TASK_CLOSED');
    expectConflict(await release(mcpWriter.token, taskId), 'TASK_NOT_RESERVED');
  });


  it('status and last editor never change because of a reservation', async () => {

    const taskId = await newTask('in_progress');
    const select = { status: true, updatedByUserId: true } as const;
    const before = await prisma.task.findUniqueOrThrow({ where: { id: taskId }, select });

    await reserved(mcpWriter.token, taskId);
    expect(await prisma.task.findUniqueOrThrow({ where: { id: taskId }, select })).toEqual(before);
    await reserved(mcpWriter.token, taskId);
    expect(await prisma.task.findUniqueOrThrow({ where: { id: taskId }, select })).toEqual(before);
    expect((await release(mcpWriter.token, taskId)).statusCode).toBe(204);
    expect(await prisma.task.findUniqueOrThrow({ where: { id: taskId }, select })).toEqual(before);
  });


  it('invalid labels are refused and nothing is written; 80 characters are accepted', async () => {

    const taskId = await newTask();
    const before = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });

    expect((await call(mcpWriter.token, 'POST', `/tasks/${taskId}/reservation`, {})).statusCode).toBe(400);

    for (const label of [null, '', '   ', 'x'.repeat(81), 'a\nb', 'a\u2028b', 'a\u2029b', 'a\u0007b', 'a\u200bb', ...INVISIBLE, ...INVISIBLE.map((c) => `a${c}b`)]) {
      expect((await reserve(mcpWriter.token, taskId, label)).statusCode, JSON.stringify(label)).toBe(400);
    }

    expect(await prisma.task.findUniqueOrThrow({ where: { id: taskId } })).toEqual(before);
    expect(await events(taskId)).toEqual([]);

    await reserved(mcpWriter.token, taskId, 'x'.repeat(80));

    for (const label of ['agent@server', 'perché', '日本語', '🤖']) {
      expect((await reserved(mcpWriter.token, await newTask(), label)).reservation.agentLabel).toBe(label);
    }
  });


  it('every read returns the reservation, whatever the requested fields', async () => {

    const taskId = await newTask();
    const { reservation } = await reserved(mcpWriter.token, taskId);

    expect(Object.keys(reservation).sort()).toEqual(['agentLabel', 'since', 'tokenName', 'until', 'user']);

    for (const query of ['', '&compact=true', '&fields=title', '&limit=200', '&limit=200&compact=true']) {
      const res = await call(webAdmin, 'GET', `/tasks?projectId=${projectId}${query}`);
      expect(res.statusCode, res.body).toBe(200);

      const body = JSON.parse(res.body) as Array<{ id: string }> | { items: Array<{ id: string }> };
      const tasks = Array.isArray(body) ? body : body.items;

      expect(tasks.find((task) => task.id === taskId)).toMatchObject({ reservation });
      expect(tasks.every((task) => 'reservation' in task)).toBe(true);
    }
  });


  it('a reservation whose token row is deleted has no holder and stays until it expires', async () => {

    const taskId = await newTask();
    const temporary = await createMcpToken(mcpWriter.userId, 'reservation-token-temporary', webWriter);
    await reserved(temporary.token, taskId);
    await prisma.mcpToken.delete({ where: { id: temporary.id } });

    expect(await readReservation(taskId)).toMatchObject({ agentLabel: LABEL, tokenName: null });
    expectConflict(await reserve(mcpWriter.token, taskId), 'TASK_RESERVED');
    expectConflict(await release(mcpWriter.token, taskId), 'TASK_RESERVED');
    expectConflict(await call(mcpWriter.token, 'PATCH', `/tasks/${taskId}`, { title: 'Changed' }), 'TASK_RESERVED');
  });


  it.each(WRITES)('%s by another token is refused and changes nothing', async (_name, write) => {

    const id = await newTask();
    const { reservation } = await reserved(mcpAdmin.token, id);
    const before = await row(id);

    const conflict = expectConflict(await write(mcpWriter.token, { id, phaseId }), 'TASK_RESERVED');

    expect(conflict.details).toEqual(reservation);

    for (const part of [LABEL, mcpAdmin.name, reservation.until]) {
      expect(conflict.message).toContain(part);
    }

    expect(await row(id)).toEqual(before);
  });


  it.each(WRITES)('%s that waited for the row sees a reservation committed in the meantime', async (_name, write) => {

    const id = await newTask();
    const before = await row(id);
    const since = new Date();
    const reservation = {
      reservedAt: since,
      reservedUntil: new Date(since.getTime() + DAY_MS),
      reservedByLabel: LABEL,
      reservedByUserId: mcpAdmin.userId,
      reservedByTokenId: mcpAdmin.id,
    };

    const { pending, held } = await prisma.$transaction(async (tx) => {
      const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
      await tx.$queryRaw`SELECT id FROM tasks WHERE id = ${id} FOR UPDATE`;

      // Wrapped in an object: returning the bare promise would wait for it before the commit.
      const started = { request: write(mcpWriter.token, { id, phaseId }) };
      await waitUntilBlockedBy(pid);

      return { pending: started, held: await tx.task.update({ where: { id }, data: reservation }) };
    }, { timeout: 10_000 });

    const conflict = expectConflict(await pending.request, 'TASK_RESERVED');

    expect(conflict.details).toMatchObject({ agentLabel: LABEL, tokenName: mcpAdmin.name, since: since.toISOString() });
    expect(held).toEqual({ ...before, ...reservation, updatedAt: held.updatedAt });
    expect(await row(id)).toEqual(held);
  });


  it.each(WRITES)('%s is open to the token of the holder, whatever the label, and to web users', async (name, write) => {

    for (const [holder, label, writer] of [
      [mcpWriter, LABEL, mcpWriter.token],
      [mcpWriter, 'other@spec', mcpWriter.token],
      [mcpAdmin, LABEL, webWriter],
    ] as const) {
      const id = await newTask();
      await reserved(holder.token, id, label);

      await expectWritten(await write(writer, { id, phaseId }), id, name);
    }
  });


  it.each(WRITES)('%s by any token works on a free task and after the reservation expired', async (name, write) => {

    const free = await newTask();
    await expectWritten(await write(mcpWriter.token, { id: free, phaseId }), free, name);

    const expired = await newTask();
    await reserved(mcpAdmin.token, expired);
    await expire(expired);
    await expectWritten(await write(mcpWriter.token, { id: expired, phaseId }), expired, name);
  });


  it.each(WRITES)('%s: a refusal records nothing and recalculates nothing', async (_name, write) => {

    // Neither stored status matches the tasks, so each recalculation would change it.
    const phase = await prisma.phase.create({ data: { projectId, title: 'Stored status', status: 'blocked' } });
    const sibling = { projectId, phaseId: phase.id, title: 'Sibling' };
    await prisma.task.create({ data: sibling });
    const { id } = await prisma.task.create({ data: sibling });
    await reserved(mcpAdmin.token, id);
    await prisma.project.update({ where: { id: projectId }, data: { status: 'completed' } });

    const state = async () => ({
      phase: (await prisma.phase.findUniqueOrThrow({ where: { id: phase.id } })).status,
      project: (await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).status,
      events: await prisma.activityEvent.count({ where: { projectId } }),
    });
    const before = await state();
    expect(before).toMatchObject({ phase: 'blocked', project: 'completed' });

    expectConflict(await write(mcpWriter.token, { id, phaseId: phase.id }), 'TASK_RESERVED');
    expect(await state()).toEqual(before);

    // The same write by the holder does record and recalculate.
    expect((await write(mcpAdmin.token, { id, phaseId: phase.id })).statusCode).toBeLessThan(300);
    const after = await state();
    expect(after.phase).not.toBe('blocked');
    expect(after).toMatchObject({ project: 'active', events: before.events + 1 });
  });


  it.each(['done', 'cancelled'])('%s frees the reservation, by PATCH and by POST, for the holder and for web users', async (status) => {

    for (const token of [mcpWriter.token, webWriter]) {

      for (const method of ['PATCH', 'POST'] as const) {
        const id = await newTask();
        await reserved(mcpWriter.token, id);

        const res = method === 'PATCH'
          ? await call(token, method, `/tasks/${id}`, { status })
          : await call(token, method, '/tasks', { id, projectId, phaseId, title: 'Closed', status });

        expect(res.statusCode, res.body).toBeLessThan(300);
        expect(JSON.parse(res.body)).toMatchObject({ status, reservation: null });
        expect(await row(id)).toMatchObject({ status, ...FREED });
        expect((await events(id)).map((event) => event.eventType)).toEqual(['task.reserved']);
      }
    }
  });


  it('other statuses and a new title leave the reservation as it was', async () => {

    const id = await newTask();
    const { reservation } = await reserved(mcpWriter.token, id);

    for (const change of [{ status: 'in_progress' }, { status: 'blocked' }, { status: 'todo' }, { title: 'Renamed' }]) {
      const patched = await call(mcpWriter.token, 'PATCH', `/tasks/${id}`, change);
      expect(patched.statusCode, patched.body).toBe(200);
      expect(JSON.parse(patched.body)).toMatchObject({ ...change, reservation });

      const posted = await call(webWriter, 'POST', '/tasks', { id, projectId, phaseId, title: 'Overwritten', ...change });
      expect(posted.statusCode, posted.body).toBe(201);
      expect(JSON.parse(posted.body)).toMatchObject({ ...change, reservation });
    }
  });


  it('a task deleted after the guard ran gives 404', async () => {

    const { TasksService } = requireDist('../dist/modules/tasks/tasks.service');
    const user = { source: 'mcp', userId: mcpWriter.userId, mcpTokenId: mcpWriter.id };

    await expect(app.get(TasksService, { strict: false }).reserve('missing-task', projectId, LABEL, user as never))
      .rejects.toMatchObject({ status: 404 });
  });


  it.each<[string, (task: Target, since: string) => ReturnType<typeof call>]>([
    ...WRITES.map(([name, write]): [string, (task: Target) => ReturnType<typeof call>] =>
      [name, (task) => write(mcpWriter.token, task)]),
    ['reserve', ({ id }) => reserve(mcpWriter.token, id)],
    ['release', ({ id }) => release(mcpWriter.token, id)],
    ['force release', ({ id }, since) => force(webAdmin, id, since)],
  ])('%s: a task recreated in another project after the grant check gives 404 and stays unchanged', async (_name, request) => {

    const { TasksService } = requireDist('../dist/modules/tasks/tasks.service');
    const service = app.get(TasksService, { strict: false }) as { lockTask: (...args: unknown[]) => Promise<unknown> };
    const lockTask = service.lockTask.bind(service);
    const id = await newTask();
    const { reservation } = await reserved(mcpWriter.token, id);
    const recreated = { ...(await row(id)), projectId: otherProjectId, phaseId: otherPhaseId };
    const recorded = await prisma.activityEvent.count();

    // The swap is committed before the lock query starts, so that query can only find the new row.
    const spy = vi.spyOn(service, 'lockTask').mockImplementationOnce(async (...args) => {
      await prisma.$transaction([prisma.task.delete({ where: { id } }), prisma.task.create({ data: recreated })]);

      return lockTask(...args);
    });

    try {
      const res = await request({ id, phaseId }, reservation.since);

      expect(spy).toHaveBeenCalledOnce();
      expect(res.statusCode, res.body).toBe(404);
    } finally {
      spy.mockRestore();
    }

    expect(await row(id)).toEqual(recreated);
    expect(await prisma.activityEvent.count()).toBe(recorded);
  });


  it('POST with the id of a task in another project gives 409 and changes nothing', async () => {

    const id = await newTask();
    const before = await row(id);
    const recorded = await prisma.activityEvent.count();
    const res = await call(webAdmin, 'POST', '/tasks', {
      id, projectId: otherProjectId, phaseId: otherPhaseId, title: 'Changed',
    });

    expect(res.statusCode, res.body).toBe(409);
    expect(await row(id)).toEqual(before);
    expect(await prisma.activityEvent.count()).toBe(recorded);
  });


  describe.each([
    ['PATCH to done', 'PATCH', { status: 'done' }],
    ['DELETE', 'DELETE', {}],
  ] as const)('%s with the reservation seen by the caller', (_name, method, change) => {

    function send(id: string, seen: Record<string, unknown>, token = webWriter) {

      return call(token, method, `/tasks/${id}`, { ...change, ...seen });
    }


    async function expectRefused(id: string, reservationSince: string | null, token?: string): Promise<void> {

      const before = await row(id);
      const reservation = await readReservation(id);
      const recorded = await prisma.activityEvent.count();
      const conflict = expectConflict(await send(id, { reservationSince }, token), 'TASK_RESERVED');

      expect(conflict.details).toEqual(reservation);
      expect(await row(id)).toEqual(before);
      expect(await prisma.activityEvent.count()).toBe(recorded);
    }


    async function expectDone(id: string, seen: Record<string, unknown>, token?: string): Promise<void> {

      const res = await send(id, seen, token);

      expect(res.statusCode, res.body).toBe(200);
      const task = await prisma.task.findUnique({ where: { id } });

      if (method === 'DELETE') {
        expect(task).toBeNull();
      } else {
        expect(task).toMatchObject({ status: 'done', ...FREED });
      }
    }


    it('seen free: refused when reserved meanwhile, accepted when still free', async () => {

      const id = await newTask();
      await reserved(mcpWriter.token, id);

      await expectRefused(id, null);
      await expectDone(await newTask(), { reservationSince: null });
    });


    it('seen reserved: refused when replaced, accepted when it is the same or renewed', async () => {

      const id = await newTask();
      const { reservation: old } = await reserved(mcpAdmin.token, id);
      await expire(id);
      const { reservation: current } = await reserved(mcpWriter.token, id);

      await expectRefused(id, old.since);
      await reserved(mcpWriter.token, id);
      await expectDone(id, { reservationSince: current.since });
    });


    it('seen reserved: accepted when it ended or expired', async () => {

      const ended = await newTask();
      const { reservation: first } = await reserved(mcpWriter.token, ended);
      await release(mcpWriter.token, ended);
      await expectDone(ended, { reservationSince: first.since });

      const expired = await newTask();
      const { reservation: second } = await reserved(mcpWriter.token, expired);
      await expire(expired);
      await expectDone(expired, { reservationSince: second.since });
    });


    it('the field adds to the check on other MCP tokens', async () => {

      const id = await newTask();
      const { reservation } = await reserved(mcpAdmin.token, id);

      await expectRefused(id, reservation.since, mcpWriter.token);
      await expectRefused(id, null, mcpAdmin.token);
      await expectDone(id, { reservationSince: reservation.since }, mcpAdmin.token);
    });


    it('without the field a reserved task is written as before', async () => {

      const id = await newTask();
      await reserved(mcpAdmin.token, id);

      await expectDone(id, {});
    });


    it('an invalid value gives 400 and changes nothing', async () => {

      const id = await newTask();
      const before = await row(id);

      for (const reservationSince of ['not-a-date', '', 0, false, [], {}]) {
        expect((await send(id, { reservationSince })).statusCode, JSON.stringify(reservationSince)).toBe(400);
      }

      expect(await row(id)).toEqual(before);
    });
  });


  it('the three events are recorded, refused requests are not', async () => {

    const taskId = await newTask();
    const first = await reserved(mcpWriter.token, taskId);
    const renewed = await reserved(mcpWriter.token, taskId);
    await reserve(mcpAdmin.token, taskId);
    await release(mcpAdmin.token, taskId);
    await force(webAdmin, taskId, '2020-01-01T00:00:00.000Z');
    await release(mcpWriter.token, taskId);
    await release(mcpWriter.token, taskId);
    const last = await reserved(mcpWriter.token, taskId);
    await force(webAdmin, taskId, last.reservation.since);

    const recorded = await events(taskId);

    expect(recorded.map((event) => [event.eventType, event.metadata])).toEqual([
      ['task.reserved', { agentLabel: LABEL, until: first.reservation.until, renewed: false }],
      ['task.reserved', { agentLabel: LABEL, until: renewed.reservation.until, renewed: true }],
      ['task.released', { agentLabel: LABEL }],
      ['task.reserved', { agentLabel: LABEL, until: last.reservation.until, renewed: false }],
      ['task.reservation_forced', { agentLabel: LABEL, tokenName: mcpWriter.name, since: last.reservation.since }],
    ]);
    expect(recorded.every((event) => event.targetType === 'task' && event.projectId === projectId)).toBe(true);
  });


  it('the project export contains no reservation data', async () => {

    const taskId = await newTask();
    await reserved(mcpWriter.token, taskId, 'export-label@spec');

    const res = await call(
      webAdmin, 'GET', `/projects/${projectId}/export?decisions=true&memory=true&completionNotes=true`,
    );

    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).toContain('Reservation task');
    expect(res.body).not.toContain('export-label@spec');
    expect(res.body).not.toContain(mcpWriter.name);
    expect(res.body).not.toContain('"reservation"');
  });
});
