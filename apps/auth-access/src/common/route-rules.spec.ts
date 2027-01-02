import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { hashPassword, hashToken } from '@roadboard/auth';
import { AppModule } from '../app.module';


type Rule = 'open' | 'session' | 'session or key' | 'handler';
type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

interface Parts { id?: string; query?: Record<string, string>; payload?: Record<string, unknown> }


// Every route of the service. `handler`: the handler itself answers 401.
const RULES: Record<string, Rule> = {
  'GET /health': 'open',
  'POST /auth/login': 'open',
  'POST /auth/register': 'open',
  'POST /auth/logout': 'handler',
  'POST /users': 'session',
  'GET /users': 'session',
  'GET /users/:id': 'session',
  'PATCH /users/:id': 'session',
  'PATCH /users/:id/password': 'session',
  'PATCH /users/:id/password/reset': 'session',
  'DELETE /users/:id': 'session',
  'POST /teams': 'session',
  'GET /teams': 'session',
  'GET /teams/:id': 'session',
  'PATCH /teams/:id': 'session',
  'DELETE /teams/:id': 'session',
  'POST /memberships': 'session',
  'GET /memberships': 'session or key',
  'PATCH /memberships/:id': 'session',
  'DELETE /memberships/:id': 'session',
  'POST /teams/:teamId/invites': 'session',
  'GET /teams/:teamId/invites': 'session',
  'DELETE /invites/:id': 'session',
  'GET /invites/by-token/:token': 'open',
  'POST /invites/by-token/:token/accept': 'session',
  'POST /grants': 'session',
  'GET /grants': 'session',
  'GET /grants/check': 'session or key',
  'DELETE /grants/:id': 'session',
  'POST /sessions/validate': 'open',
  'GET /sessions': 'session',
  'DELETE /sessions/:id': 'session',
  'POST /tokens/validate': 'open',
  'POST /tokens': 'session',
  'GET /tokens': 'session',
  'DELETE /tokens/:id': 'session',
};


function routesWith(...rules: Rule[]): string[] {

  return Object.keys(RULES).filter((route) => rules.includes(RULES[route]!));
}


function session(userId: string, role: string, status: string, changes: { revokedAt?: Date; expiresAt?: Date } = {}) {

  return {
    id: `s-${userId}`, userId, expiresAt: new Date(Date.now() + 60_000), revokedAt: null,
    user: { id: userId, role, status }, ...changes,
  };
}


const SESSIONS: Record<string, unknown> = {
  [hashToken('active')]: session('u1', 'developer', 'active'),
  [hashToken('admin')]: session('u2', 'admin', 'active'),
  [hashToken('inactive')]: session('u3', 'admin', 'inactive'),
  [hashToken('revoked')]: session('u1', 'developer', 'active', { revokedAt: new Date() }),
  [hashToken('expired')]: session('u1', 'developer', 'active', { expiresAt: new Date(Date.now() - 1000) }),
};
const KEYS: Record<string, unknown> = {
  [hashToken('key')]: {
    id: 'k1', userId: 'u1', scopes: [], status: 'active', revokedAt: null, expiresAt: null, user: { status: 'active' },
  },
};

// Only what the guards, the open routes and the tests on user ids need; any other access makes a handler answer 500, never 401.
const prisma = {
  $connect: async () => undefined,
  $disconnect: async () => undefined,
  session: {
    findUnique: async ({ where }: { where: { token?: string } }) => SESSIONS[where.token ?? ''] ?? null,
    findMany: async () => [],
    update: async () => ({}),
    deleteMany: async () => ({}),
  },
  mcpToken: {
    findUnique: async ({ where }: { where: { tokenHash?: string } }) => KEYS[where.tokenHash ?? ''] ?? null,
    findMany: async () => [],
    create: async () => ({}),
    deleteMany: async () => ({}),
  },
  team: { createManyAndReturn: async () => [{ id: 't1' }] },
  teamMembership: { findMany: async () => [], create: async () => ({}), deleteMany: async () => ({}) },
  projectGrant: { findMany: async () => [] },
  user: {
    findUnique: async ({ where }: { where: { id?: string } }) => (
      where.id === 'u1' ? { id: 'u1', password: await hashPassword('x') } : null
    ),
    findFirst: async () => ({}),
    create: async () => ({ id: 'u9', username: 'x', displayName: 'x' }),
    update: async () => ({ id: 'u1' }),
    delete: async () => ({ id: 'u1' }),
  },
  teamInvite: { findUnique: async () => null },
  $transaction: async (cb: (tx: unknown) => unknown): Promise<unknown> => cb(prisma),
};


const SAMPLE_BODY = { username: 'x', password: 'x', token: 'x', currentPassword: 'x', newPassword: 'x' };

// A valid query of the user `userId` for the routes that also accept an MCP key.
const OWN_QUERY: Record<string, (userId: string) => Parts> = {
  'GET /memberships': (userId) => ({ query: { userId } }),
  'GET /grants/check': (userId) => ({
    query: { projectId: 'p1', subjectType: 'user', subjectId: userId, grantType: 'project.read' },
  }),
};


describe('route rules', () => {

  const registered: string[] = [];
  let app: NestFastifyApplication;


  beforeAll(async () => {

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider('PRISMA').useValue(prisma)
      .compile();
    // Without the automatic HEAD of each GET, a HEAD in the list is always a declared route.
    const adapter = new FastifyAdapter({ exposeHeadRoutes: false });

    adapter.getInstance().addHook('onRoute', ({ method, url }) => {

      for (const name of [method].flat()) {
        registered.push(`${name} ${url}`);
      }
    });
    app = moduleRef.createNestApplication<NestFastifyApplication>(adapter, { logger: false });
    await app.init();
    await adapter.getInstance().ready();
  });


  afterAll(async () => {

    await app?.close();
  });


  function send(route: string, token?: string, { id = 'x', query = {}, payload }: Parts = {}) {

    const [method, url] = route.split(' ') as [Method, string];
    const hasBody = method === 'POST' || method === 'PATCH';

    return app.inject({
      method,
      url: url.replace(/:\w+/g, id),
      query,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      ...(hasBody ? { payload: payload ?? SAMPLE_BODY } : {}),
    });
  }


  it('the table and the registered routes are the same set', () => {

    const withoutRule = registered.filter((route) => !(route in RULES));
    const withoutRoute = Object.keys(RULES).filter((route) => !registered.includes(route));

    expect(withoutRule, 'routes without a rule in the table').toEqual([]);
    expect(withoutRoute, 'rules without a route').toEqual([]);
  });


  it.each(routesWith('session', 'session or key'))('%s: needs a current login of an active user', async (route) => {

    expect((await send(route)).statusCode).toBe(401);
    expect((await send(route, 'unknown')).statusCode).toBe(401);
    expect((await send(route, 'inactive')).statusCode).toBe(401);
    expect((await send(route, 'revoked')).statusCode).toBe(401);
    expect((await send(route, 'expired')).statusCode).toBe(401);
    expect((await send(route, 'active')).statusCode).not.toBe(401);
  });


  it.each(routesWith('session'))('%s: 401 with a valid MCP key', async (route) => {

    expect((await send(route, 'key')).statusCode).toBe(401);
  });


  it.each(routesWith('session or key'))('%s: accepts a valid MCP key', async (route) => {

    expect((await send(route, 'key', OWN_QUERY[route]?.('u1'))).statusCode).toBe(200);
  });


  it.each(routesWith('handler'))('%s: the handler accepts only a login', async (route) => {

    expect((await send(route)).statusCode).toBe(401);
    expect((await send(route, 'unknown')).statusCode).toBe(401);
    expect((await send(route, 'key')).statusCode).toBe(401);
    expect((await send(route, 'active')).statusCode).toBe(201);
  });


  it.each(routesWith('open'))('%s: reaches the handler without a login', async (route) => {

    // Login and the two validate routes answer 401 to the sample body, with their own message.
    expect((await send(route)).body).not.toContain('Missing or invalid Authorization header');
  });


  it.each([
    ['POST /users', 201],
    ['PATCH /users/:id', 200],
    ['PATCH /users/:id/password', 200],
    ['PATCH /users/:id/password/reset', 200],
    ['DELETE /users/:id', 200],
  ])('%s on another user: only for a global admin', async (route, status) => {

    expect((await send(route, 'active')).statusCode).toBe(403);
    expect((await send(route, 'admin', { id: 'u1' })).statusCode).toBe(status);
  });


  it.each(['PATCH /users/:id', 'PATCH /users/:id/password'])('%s on the caller itself is not refused', async (route) => {

    expect((await send(route, 'active', { id: 'u1' })).statusCode).toBe(200);
  });


  it.each<[string, number, (userId: string) => Parts]>([
    ['POST /tokens', 201, (userId) => ({ payload: { userId, name: 'k', scopes: [] } })],
    ['GET /tokens', 200, (userId) => ({ query: { userId } })],
    ['GET /sessions', 200, (userId) => ({ query: { userId } })],
    ['GET /memberships', 200, OWN_QUERY['GET /memberships']!],
    ['GET /grants/check', 200, OWN_QUERY['GET /grants/check']!],
  ])('%s: only for the user id of the caller', async (route, status, parts) => {

    expect((await send(route, 'active', parts('u2'))).statusCode).toBe(403);
    expect((await send(route, 'active', parts('u1'))).statusCode).toBe(status);
  });


  it.each([{ role: 'admin' }, { status: 'active' }])('PATCH /users/:id with %o: only for a global admin', async (payload) => {

    expect((await send('PATCH /users/:id', 'active', { id: 'u1', payload })).statusCode).toBe(403);
    expect((await send('PATCH /users/:id', 'admin', { id: 'u1', payload })).statusCode).toBe(200);
  });
});
