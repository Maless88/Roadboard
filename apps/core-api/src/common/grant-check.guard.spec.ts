import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import type { ExecutionContext } from '@nestjs/common';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import type { PrismaClient } from '@roadboard/database';
import { GrantCheckGuard } from './grant-check.guard';
import { GRANT_RESOURCE_KEY, type GrantResourceType, REQUIRED_GRANT_KEY } from './require-grant.decorator';


vi.mock('@roadboard/config', () => ({
  optionalEnv: (_name: string, fallback: string) => fallback,
}));


const X = 'project-x';
const Y = 'project-y';
const TASK_OF_Y = 'task-of-y';
const PHASE_OF_Y = 'phase-of-y';
const UNKNOWN_ID = 'unknown-id';
// The same id in every table, each row in a different project.
const SHARED_ID = 'shared-id';
const CREDENTIAL = 'Bearer caller-credential';
const BAD_SHAPE = 'projectId must be a non-empty string.';
const MISMATCH = 'projectId does not match the resource.';


interface RequestParts {
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: unknown;
  // What the controller declares with @GrantResource.
  resource?: GrantResourceType;
}


// Fastify 5 (fast-querystring) builds the query with a null prototype.
function nullProto(entries: Record<string, unknown> = {}): Record<string, unknown> {
  return Object.assign(Object.create(null) as Record<string, unknown>, entries);
}


function makeContext(parts: RequestParts): ExecutionContext {

  const request = {
    headers: { authorization: CREDENTIAL },
    user: { sessionId: 's', userId: 'user-u', username: 'u', displayName: 'U', expiresAt: '' },
    params: parts.params ?? {},
    query: parts.query ?? nullProto(),
    body: parts.body,
  };

  return {
    getHandler: () => () => undefined,
    getClass: () => ({ resource: parts.resource }),
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}


function makePrisma(): PrismaClient {

  const none = { findUnique: vi.fn().mockResolvedValue(null) };
  const byId = (rows: Record<string, unknown>) => ({
    findUnique: vi.fn(async ({ where }: { where: { id: string } }) => rows[where.id] ?? null),
  });

  // Ids are client-supplied: X owns projects whose ids equal Y's task and phase ids.
  return {
    project: byId({ [X]: { id: X }, [Y]: { id: Y }, [TASK_OF_Y]: { id: TASK_OF_Y }, [PHASE_OF_Y]: { id: PHASE_OF_Y }, [SHARED_ID]: { id: SHARED_ID } }),
    task: byId({ [TASK_OF_Y]: { projectId: Y }, [SHARED_ID]: { projectId: 'p-task' } }),
    phase: byId({ [PHASE_OF_Y]: { projectId: Y }, [SHARED_ID]: { projectId: 'p-phase' } }),
    decision: byId({ [SHARED_ID]: { projectId: 'p-decision' } }),
    memoryEntry: byId({ [SHARED_ID]: { projectId: 'p-memory' } }),
    codeRepository: none,
    domainGroup: none,
  } as unknown as PrismaClient;
}


function checkedProjects(fetchMock: ReturnType<typeof vi.fn>): string[] {
  return fetchMock.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('projectId') ?? '');
}


describe('GrantCheckGuard project resolution', () => {

  let guard: GrantCheckGuard;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {

    const reflector = {
      getAllAndOverride: vi.fn((key: string, [, cls]: [unknown, { resource?: GrantResourceType }]) =>
        (key === GRANT_RESOURCE_KEY ? cls.resource : 'project.read')),
    } as unknown as Reflector;
    guard = new GrantCheckGuard(reflector, makePrisma());
    fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ allowed: true }) });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });


  async function expectRejected(parts: RequestParts, type: typeof BadRequestException | typeof ForbiddenException, message: string) {

    const error = await guard.canActivate(makeContext(parts)).then(() => null, (e: unknown) => e);

    expect(error).toBeInstanceOf(type);
    const response = (error as BadRequestException).getResponse() as { message: string };
    expect(response.message).toBe(message);
    expect(JSON.stringify(response)).not.toContain(X);
    expect(JSON.stringify(response)).not.toContain(Y);
    expect(JSON.stringify(response)).not.toContain(TASK_OF_Y);
    expect(JSON.stringify(response)).not.toContain(PHASE_OF_Y);
    expect(fetchMock).not.toHaveBeenCalled();
  }


  async function expectChecked(parts: RequestParts, project: string) {

    const context = makeContext(parts);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(checkedProjects(fetchMock)).toEqual([project]);
    expect(context.switchToHttp().getRequest().checkedProjectId).toBe(project);
    expect(fetchMock.mock.calls[0]![1]).toEqual({ headers: { authorization: CREDENTIAL } });
  }


  describe('present projectId that is not a non-empty string -> 400', () => {

    it('?projectId= without a path project', async () => {
      await expectRejected({ query: nullProto({ projectId: '' }) }, BadRequestException, BAD_SHAPE);
    });

    it('?projectId= with a path project', async () => {
      await expectRejected({ params: { projectId: Y }, query: nullProto({ projectId: '' }) }, BadRequestException, BAD_SHAPE);
    });

    it('?projectId=a&projectId=a (array, even if equal)', async () => {
      await expectRejected({ params: { projectId: X }, query: nullProto({ projectId: [X, X] }) }, BadRequestException, BAD_SHAPE);
    });

    it('body projectId: 123', async () => {
      await expectRejected({ body: { projectId: 123 } }, BadRequestException, BAD_SHAPE);
    });

    it("body projectId: ''", async () => {
      await expectRejected({ body: { projectId: '' } }, BadRequestException, BAD_SHAPE);
    });

    it('body projectId: undefined (present key)', async () => {
      await expectRejected({ body: { projectId: undefined } }, BadRequestException, BAD_SHAPE);
    });

    it('body projectId: null', async () => {
      await expectRejected({ body: { projectId: null } }, BadRequestException, BAD_SHAPE);
    });

    it('body projectId: object', async () => {
      await expectRejected({ body: { projectId: { id: X } } }, BadRequestException, BAD_SHAPE);
    });

    it('empty path projectId', async () => {
      await expectRejected({ params: { projectId: '' } }, BadRequestException, BAD_SHAPE);
    });

    it('shape is checked before the :id lookup (unknown :id + ?projectId= -> 400)', async () => {
      await expectRejected({ params: { id: UNKNOWN_ID }, query: nullProto({ projectId: '' }), resource: 'task' }, BadRequestException, BAD_SHAPE);
    });
  });


  describe('candidates that differ -> 400', () => {

    it('path Y + query X', async () => {
      await expectRejected({ params: { projectId: Y }, query: nullProto({ projectId: X }) }, BadRequestException, MISMATCH);
    });

    it('path Y + body X', async () => {
      await expectRejected({ params: { projectId: Y }, body: { projectId: X } }, BadRequestException, MISMATCH);
    });

    it('query X + body Y', async () => {
      await expectRejected({ query: nullProto({ projectId: X }), body: { projectId: Y } }, BadRequestException, MISMATCH);
    });

    it(':id of Y + query X (GET/PATCH /tasks/:id?projectId=X)', async () => {
      await expectRejected({ params: { id: TASK_OF_Y }, query: nullProto({ projectId: X }), resource: 'task' }, BadRequestException, MISMATCH);
    });

    it(':id of Y + body X (PATCH /phases/:id { projectId: X })', async () => {
      await expectRejected({ params: { id: PHASE_OF_Y }, body: { projectId: X }, resource: 'phase' }, BadRequestException, MISMATCH);
    });

    it('project :id Y + query X (GET /projects/Y?projectId=X)', async () => {
      await expectRejected({ params: { id: Y }, query: nullProto({ projectId: X }), resource: 'project' }, BadRequestException, MISMATCH);
    });
  });


  describe('single resolved project -> grant checked against it', () => {

    it('path project only', async () => {
      await expectChecked({ params: { projectId: Y } }, Y);
    });

    it('path Y + query Y + body Y', async () => {
      await expectChecked({ params: { projectId: Y }, query: nullProto({ projectId: Y }), body: { projectId: Y } }, Y);
    });

    it('query only (list endpoint)', async () => {
      await expectChecked({ query: nullProto({ projectId: X }) }, X);
    });

    it('body only (create endpoint)', async () => {
      await expectChecked({ body: { projectId: X, title: 't' } }, X);
    });

    it(':id of Y + query Y -> checked against Y', async () => {
      await expectChecked({ params: { id: TASK_OF_Y }, query: nullProto({ projectId: Y }), resource: 'task' }, Y);
    });

    it(':id of Y + body Y (PATCH /phases/:id with matching projectId) -> checked against Y', async () => {
      await expectChecked({ params: { id: PHASE_OF_Y }, body: { projectId: Y, title: 't' }, resource: 'phase' }, Y);
    });

    it(':id of Y alone -> checked against Y', async () => {
      await expectChecked({ params: { id: TASK_OF_Y }, resource: 'task' }, Y);
    });

    it(':id is not resolved when params.projectId is present', async () => {
      await expectChecked({ params: { projectId: X, id: TASK_OF_Y }, resource: 'task' }, X);
    });

    it('a Buffer body is not a candidate and does not throw', async () => {
      await expectChecked({ params: { id: Y }, body: Buffer.from('{"projectId":"project-x"}'), resource: 'project' }, Y);
    });

    it('an array or stream body is not a candidate', async () => {
      await expectChecked({ params: { projectId: Y }, body: [{ projectId: X }] }, Y);
      fetchMock.mockClear();
      await expectChecked({ params: { projectId: Y }, body: Readable.from([]) }, Y);
    });

    it('a null-prototype body is read', async () => {
      await expectRejected({ params: { projectId: Y }, body: nullProto({ projectId: X }) }, BadRequestException, MISMATCH);
    });
  });


  describe(':id is resolved only in the table the route declares', () => {

    const expected: Array<[GrantResourceType, string]> = [
      ['project', SHARED_ID],
      ['task', 'p-task'],
      ['phase', 'p-phase'],
      ['decision', 'p-decision'],
      ['memory', 'p-memory'],
    ];

    for (const [resource, project] of expected) {

      it(`@GrantResource('${resource}') -> checked against the ${resource} row's project`, async () => {
        await expectChecked({ params: { id: SHARED_ID }, resource }, project);
      });
    }

    it('a project whose id equals a task of Y does not decide a task route (checked against Y)', async () => {
      await expectChecked({ params: { id: TASK_OF_Y }, resource: 'task' }, Y);
    });

    it('a project whose id equals a phase of Y does not decide a phase route (checked against Y)', async () => {
      await expectChecked({ params: { id: PHASE_OF_Y }, resource: 'phase' }, Y);
    });

    it('a declared table without the id -> 403, even when another table has it', async () => {
      await expectRejected({ params: { id: TASK_OF_Y }, resource: 'memory' }, ForbiddenException, 'Unable to resolve project for grant check');
    });

    it('bare :id without @GrantResource -> 403, even when the id exists', async () => {
      await expectRejected({ params: { id: TASK_OF_Y } }, ForbiddenException, 'Unable to resolve project for grant check');
    });

    it('bare :id without @GrantResource + matching ?projectId -> 403', async () => {
      await expectRejected({ params: { id: Y }, query: nullProto({ projectId: Y }) }, ForbiddenException, 'Unable to resolve project for grant check');
    });
  });


  describe('fail-closed and no-candidate paths', () => {

    it('unknown :id + query X -> 403', async () => {
      await expectRejected({ params: { id: UNKNOWN_ID }, query: nullProto({ projectId: X }), resource: 'task' }, ForbiddenException, 'Unable to resolve project for grant check');
    });

    it('unknown :id alone -> 403', async () => {
      await expectRejected({ params: { id: UNKNOWN_ID }, resource: 'task' }, ForbiddenException, 'Unable to resolve project for grant check');
    });

    it('no projectId anywhere and no :id -> allowed without a grant check', async () => {
      await expect(guard.canActivate(makeContext({ body: { title: 't' } }))).resolves.toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('a denied grant on the resolved project -> 403', async () => {

      fetchMock.mockResolvedValue({ ok: true, json: async () => ({ allowed: false }) });

      const context = makeContext({ params: { projectId: Y } });

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException);
      expect(checkedProjects(fetchMock)).toEqual([Y]);
      expect(context.switchToHttp().getRequest()).not.toHaveProperty('checkedProjectId');
    });

    it('a check answered with 401 -> 403', async () => {

      fetchMock.mockResolvedValue({ ok: false, status: 401, json: async () => ({}) });

      await expect(guard.canActivate(makeContext({ params: { projectId: Y } }))).rejects.toBeInstanceOf(ForbiddenException);
    });
  });
});


// Every controller route that requires a grant and addresses a bare :id (no :projectId) must
// declare its table with @GrantResource; otherwise the guard answers 403 on it. The scan reads the
// same metadata the guard reads, and checks every controller path x method path alias on its own.
describe('controllers with bare :id grant routes declare @GrantResource', () => {

  // Bare-:id grant routes today. A change here must be deliberate: update it together with the
  // controllers, so a route the scan silently stops seeing fails the test.
  const EXPECTED_BARE_ID_GRANT_ROUTES = 21;
  const MODULES = join(__dirname, '..', 'modules');

  function controllerFiles(dir: string): string[] {

    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);

      if (entry.isDirectory()) return controllerFiles(path);

      return entry.name.endsWith('.controller.ts') ? [path] : [];
    });
  }

  function aliases(value: unknown): string[] {
    return (Array.isArray(value) ? value : [value]).filter((p): p is string => typeof p === 'string');
  }

  function hasSegment(route: string, segment: string): boolean {
    return route.split('/').includes(segment);
  }

  it('scans every controller under src/modules', async () => {

    const reflector = new Reflector();
    const files = controllerFiles(MODULES);
    const offenders: string[] = [];
    const declared: string[] = [];
    // A *.controller.ts that exports no controller class would escape the scan.
    const withoutController: string[] = [];

    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {

      const exports = (await import(file)) as Record<string, unknown>;

      if (!Object.values(exports).some((v) => typeof v === 'function' && Reflect.hasMetadata(PATH_METADATA, v))) {
        withoutController.push(file);
      }

      for (const value of Object.values(exports)) {

        if (typeof value !== 'function' || !Reflect.hasMetadata(PATH_METADATA, value)) continue;

        const controller = value as unknown as { name: string; prototype: Record<string, unknown> } & (new () => unknown);

        for (const name of Object.getOwnPropertyNames(controller.prototype)) {

          const handler = controller.prototype[name];

          if (name === 'constructor' || typeof handler !== 'function' || !Reflect.hasMetadata(PATH_METADATA, handler)) continue;

          const targets = [handler as () => unknown, controller];
          const grant = reflector.getAllAndOverride(REQUIRED_GRANT_KEY, targets);
          const resource = reflector.getAllAndOverride(GRANT_RESOURCE_KEY, targets);

          if (!grant) continue;

          for (const classPath of aliases(Reflect.getMetadata(PATH_METADATA, controller))) {
            for (const methodPath of aliases(Reflect.getMetadata(PATH_METADATA, handler))) {

              const route = [classPath, methodPath].join('/').split('/').filter(Boolean).join('/');

              if (hasSegment(route, ':id') && !hasSegment(route, ':projectId')) {
                (resource ? declared : offenders).push(`${controller.name}.${name} ${route}`);
              }
            }
          }
        }
      }
    }

    expect(withoutController, `controller files without an exported controller: ${withoutController.join(', ')}`).toEqual([]);
    expect(offenders).toEqual([]);
    expect(declared).toHaveLength(EXPECTED_BARE_ID_GRANT_ROUTES);
  }, 60_000);
});
