import { TasksService } from './tasks.service';


function buildService(findManyImpl: (args: Record<string, unknown>) => Promise<unknown>) {

  const prisma = {
    task: {
      findMany: vi.fn(findManyImpl),
      count: vi.fn(async () => 7),
    },
  } as unknown;
  const audit = {} as unknown;
  return {
    service: new TasksService(prisma as never, audit as never),
    findMany: (prisma as { task: { findMany: ReturnType<typeof vi.fn> } }).task.findMany,
    count: (prisma as { task: { count: ReturnType<typeof vi.fn> } }).task.count,
  };
}


describe('TasksService.findAll', () => {

  it('legacy call without limit returns flat array with include', async () => {
    const fixtures = [{ id: 't1' }, { id: 't2' }];
    const { service, findMany } = buildService(async () => fixtures);

    const result = await service.findAll({ projectId: 'p1' });

    expect(result).toEqual(fixtures.map((task) => ({ ...task, reservation: null })));
    const args = findMany.mock.calls[0][0] as Record<string, unknown>;
    expect(args.include).toBeDefined();
    expect(args.select).toBeUndefined();
    expect(args.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
  });


  it('compact=true uses select preset and excludes description', async () => {
    const { service, findMany } = buildService(async () => [{ id: 't1' }]);

    await service.findAll({ projectId: 'p1', compact: true });

    const args = findMany.mock.calls[0][0] as { select: Record<string, true> };
    expect(args.select.id).toBe(true);
    expect(args.select.title).toBe(true);
    expect(args.select.status).toBe(true);
    expect(args.select.description).toBeUndefined();
    expect(args.select.completionNotes).toBeUndefined();
  });


  it('explicit fields override compact preset', async () => {
    const { service, findMany } = buildService(async () => [{ id: 't1' }]);

    await service.findAll({ projectId: 'p1', fields: ['title', 'description'] });

    const args = findMany.mock.calls[0][0] as { select: Record<string, true> };
    expect(args.select.id).toBe(true);
    expect(args.select.title).toBe(true);
    expect(args.select.description).toBe(true);
    expect(args.select.priority).toBeUndefined();
  });


  it('limit triggers paginated response with nextCursor when more rows exist', async () => {
    const rows = Array.from({ length: 3 }, (_, i) => ({ id: `t${i + 1}` }));
    const { service, findMany } = buildService(async () => rows);

    const result = await service.findAll({ projectId: 'p1', limit: 2 });

    expect(findMany.mock.calls[0][0]).toMatchObject({ take: 3 });
    expect(result).toEqual({
      items: [{ ...rows[0], reservation: null }, { ...rows[1], reservation: null }],
      nextCursor: 't2',
    });
  });


  it('limit returns nextCursor=null when fewer rows than limit+1', async () => {
    const rows = [{ id: 't1' }];
    const { service } = buildService(async () => rows);

    const result = await service.findAll({ projectId: 'p1', limit: 5 });

    expect(result).toEqual({ items: [{ id: 't1', reservation: null }], nextCursor: null });
  });


  it('cursor is forwarded with skip:1', async () => {
    const { service, findMany } = buildService(async () => []);

    await service.findAll({ projectId: 'p1', limit: 10, cursor: 'tX' });

    const args = findMany.mock.calls[0][0] as Record<string, unknown>;
    expect(args.cursor).toEqual({ id: 'tX' });
    expect(args.skip).toBe(1);
  });


  it('statuses filter uses one global query with stable pagination', async () => {
    const rows = [
      { id: 't3', status: 'todo' },
      { id: 't2', status: 'in_progress' },
      { id: 't1', status: 'blocked' },
    ];
    const { service, findMany } = buildService(async () => rows);

    const result = await service.findAll({
      projectId: 'p1',
      statuses: ['todo', 'in_progress', 'blocked'],
      limit: 2,
      cursor: 't4',
      compact: true,
    });

    expect(findMany).toHaveBeenCalledTimes(1);
    const args = findMany.mock.calls[0][0] as Record<string, unknown>;
    expect(args.where).toMatchObject({
      projectId: 'p1',
      status: { in: ['todo', 'in_progress', 'blocked'] },
    });
    expect(args.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect(args.cursor).toEqual({ id: 't4' });
    expect(args.skip).toBe(1);
    expect(args.take).toBe(3);
    expect(result).toEqual({
      items: [{ ...rows[0], reservation: null }, { ...rows[1], reservation: null }],
      nextCursor: 't2',
    });
  });


  it('updatedSince adds gt filter and asc ordering', async () => {
    const { service, findMany } = buildService(async () => []);

    await service.findAll({ projectId: 'p1', updatedSince: '2026-01-01T00:00:00.000Z' });

    const args = findMany.mock.calls[0][0] as Record<string, unknown>;
    expect(args.where).toMatchObject({ projectId: 'p1' });
    expect((args.where as Record<string, unknown>).updatedAt).toEqual({
      gt: new Date('2026-01-01T00:00:00.000Z'),
    });
    expect(args.orderBy).toEqual([{ updatedAt: 'asc' }, { id: 'asc' }]);
  });
});


describe('TasksService.count', () => {

  it('counts with a single status filter', async () => {
    const { service, count } = buildService(async () => []);

    const result = await service.count({ projectId: 'p1', status: 'todo' });

    expect(result).toBe(7);
    expect(count).toHaveBeenCalledWith({
      where: {
        projectId: 'p1',
        status: 'todo',
      },
    });
  });


  it('counts multiple statuses with one Prisma in filter', async () => {
    const { service, count } = buildService(async () => []);

    await service.count({ projectId: 'p1', statuses: ['todo', 'blocked'] });

    expect(count).toHaveBeenCalledTimes(1);
    expect(count).toHaveBeenCalledWith({
      where: {
        projectId: 'p1',
        status: { in: ['todo', 'blocked'] },
      },
    });
  });


  it('rejects status combined with statuses', async () => {
    const { service, count } = buildService(async () => []);

    await expect(service.count({ projectId: 'p1', status: 'todo', statuses: ['blocked'] }))
      .rejects.toThrow('Use either status or statuses');
    expect(count).not.toHaveBeenCalled();
  });


  it('rejects empty statuses', async () => {
    const { service, count } = buildService(async () => []);

    await expect(service.count({ projectId: 'p1', statuses: [] }))
      .rejects.toThrow('statuses must contain at least one status');
    expect(count).not.toHaveBeenCalled();
  });


  it('rejects unknown status values before counting', async () => {
    const { service, count } = buildService(async () => []);

    await expect(service.count({ projectId: 'p1', statuses: ['not-a-status' as never] }))
      .rejects.toThrow('statuses contains an invalid task status');
    expect(count).not.toHaveBeenCalled();
  });
});


const MOCK_USER = {
  userId: 'u1',
  username: 'tester',
  displayName: 'Tester',
  sessionId: 'sess',
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  source: 'web',
};


function buildCreateService(existing: { id: string; projectId: string; [column: string]: unknown } | null) {

  const prisma = {
    $transaction: vi.fn(async (run: (tx: unknown) => Promise<unknown>): Promise<unknown> => run(prisma)),
    // Called as a tagged template: the statement, then the id and the project.
    $queryRaw: vi.fn(async (_sql: unknown, id: string, projectId: string) =>
      (existing?.id === id && existing.projectId === projectId ? [{ id }] : [])),
    task: {
      findUnique: vi.fn(async () => existing),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: data.id ?? 'generated-id',
        projectId: data.projectId,
        phaseId: data.phaseId,
        title: data.title,
      })),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
        id: where.id,
        projectId: existing?.projectId,
        phaseId: data.phaseId,
        title: data.title,
      })),
      delete: vi.fn(async () => existing),
      findMany: vi.fn(async () => []),
    },
    phase: { findMany: vi.fn(async () => []), update: vi.fn(async () => ({})) },
    project: { findUnique: vi.fn(async () => ({ status: 'active' })), update: vi.fn(async () => ({})) },
  };
  const audit = { recordForUser: vi.fn(async () => ({ id: 'evt' })) };
  return { service: new TasksService(prisma as never, audit as never), prisma, audit };
}


describe('TasksService.create with client-provided id', () => {

  it('creates a new row with the provided id when none exists', async () => {

    const { service, prisma, audit } = buildCreateService(null);

    const result = await service.create(
      { id: 'task-1', projectId: 'p1', phaseId: 'ph1', title: 'T' } as never,
      MOCK_USER as never,
    );

    expect(prisma.task.create).toHaveBeenCalledOnce();
    const data = prisma.task.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.id).toBe('task-1');
    expect(data.createdByUserId).toBe('u1');
    expect(result.id).toBe('task-1');
    expect(audit.recordForUser).toHaveBeenCalledWith(
      MOCK_USER, 'task.created', 'task', 'task-1', 'p1', expect.any(Object),
    );
  });


  it('updates the existing row without touching createdByUserId', async () => {

    const { service, prisma, audit } = buildCreateService({ id: 'task-1', projectId: 'p1' });

    await service.create(
      { id: 'task-1', projectId: 'p1', phaseId: 'ph2', title: 'Updated' } as never,
      MOCK_USER as never,
    );

    expect(prisma.task.create).not.toHaveBeenCalled();
    expect(prisma.task.update).toHaveBeenCalledOnce();
    const data = prisma.task.update.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.title).toBe('Updated');
    expect(data.createdByUserId).toBeUndefined();
    expect(data.updatedByUserId).toBe('u1');
    expect(audit.recordForUser).toHaveBeenCalledWith(
      MOCK_USER, 'task.updated', 'task', 'task-1', 'p1', expect.any(Object),
    );
  });


  it('rejects with 409 when the id belongs to another project', async () => {

    const { service, prisma } = buildCreateService({ id: 'task-1', projectId: 'other' });

    await expect(
      service.create(
        { id: 'task-1', projectId: 'p1', phaseId: 'ph1', title: 'T' } as never,
        MOCK_USER as never,
      ),
    ).rejects.toThrow();

    expect(prisma.task.create).not.toHaveBeenCalled();
    expect(prisma.task.update).not.toHaveBeenCalled();
  });
});


const RESERVED_TASK = {
  id: 'task-1',
  projectId: 'p1',
  phaseId: 'ph1',
  title: 'T',
  status: 'todo',
  reservedAt: new Date(Date.now() - 60_000),
  reservedUntil: new Date(Date.now() + 60_000),
  reservedByLabel: 'agent@spec',
  reservedByUserId: 'u1',
  reservedByTokenId: 'token-a',
  reservedByToken: { name: 'Token A' },
};

const FREED = {
  reservedAt: null, reservedUntil: null, reservedByLabel: null, reservedByUserId: null, reservedByTokenId: null,
};

const MCP_A = { ...MOCK_USER, source: 'mcp', mcpTokenId: 'token-a' };
const MCP_B = { ...MOCK_USER, source: 'mcp', mcpTokenId: 'token-b' };

type Write = (service: TasksService, user: unknown, status?: string) => Promise<unknown>;

const update: Write = (service, user, status) => service.update('task-1', 'p1', { title: 'New', status } as never, user as never);
const overwrite: Write = (service, user, status) => service.create(
  { id: 'task-1', projectId: 'p1', phaseId: 'ph1', title: 'New', status } as never, user as never,
);
const remove: Write = (service, user) => service.delete('task-1', 'p1', undefined, user as never);


describe.each([['update', update], ['overwriting create', overwrite], ['delete', remove]])('TasksService %s on a reserved task', (_name, write) => {

  it.each([
    ['another token', RESERVED_TASK],
    ['any token when the token row is deleted', { ...RESERVED_TASK, reservedByTokenId: null, reservedByToken: null }],
  ])('refuses %s and does nothing else', async (_case, row) => {

    const { service, prisma, audit } = buildCreateService(row);

    await expect(write(service, MCP_B)).rejects.toMatchObject({
      status: 409,
      response: { error: 'TASK_RESERVED', details: { agentLabel: 'agent@spec', until: row.reservedUntil } },
    });

    expect(prisma.task.update).not.toHaveBeenCalled();
    expect(prisma.task.delete).not.toHaveBeenCalled();
    expect(audit.recordForUser).not.toHaveBeenCalled();
    expect(prisma.phase.findMany).not.toHaveBeenCalled();
    expect(prisma.task.findMany).not.toHaveBeenCalled();
  });


  it.each([
    ['the holder', MCP_A, RESERVED_TASK],
    ['a web user', MOCK_USER, RESERVED_TASK],
    ['another token once it expired', MCP_B, { ...RESERVED_TASK, reservedUntil: new Date(Date.now() - 1000) }],
    ['another token when it is free', MCP_B, { ...RESERVED_TASK, ...FREED }],
  ])('accepts %s', async (_case, user, row) => {

    const { service, prisma, audit } = buildCreateService(row);

    await write(service, user);

    expect(prisma.task.update.mock.calls.length + prisma.task.delete.mock.calls.length).toBe(1);
    expect(audit.recordForUser).toHaveBeenCalledOnce();
  });


  it('gives 404 without reading or writing a row it could not lock', async () => {

    const { service, prisma } = buildCreateService(RESERVED_TASK);
    prisma.$queryRaw.mockResolvedValue([]);
    const lookups = write === overwrite ? 1 : 0;

    await expect(write(service, MCP_A)).rejects.toMatchObject({ status: 404 });

    expect(prisma.task.findUnique).toHaveBeenCalledTimes(lookups);
    expect(prisma.task.update).not.toHaveBeenCalled();
    expect(prisma.task.delete).not.toHaveBeenCalled();
  });
});


describe.each<[string, Write]>([
  ['update', update],
  ['overwriting create', overwrite],
  ['delete', remove],
  ['reserve', (service) => service.reserve('task-1', 'p1', 'agent@spec', MCP_A as never)],
  ['release', (service) => service.release('task-1', 'p1', 'agent@spec', MCP_A as never)],
  ['forceRelease', (service) => service.forceRelease('task-1', 'p1', RESERVED_TASK.reservedAt, MOCK_USER as never)],
])('TasksService %s when the id belongs to another project under the lock', (_name, write) => {

  it('gives 404 and writes nothing', async () => {

    const { service, prisma, audit } = buildCreateService({ ...RESERVED_TASK, projectId: 'other' });

    if (write === overwrite) {
      prisma.task.findUnique.mockResolvedValueOnce(RESERVED_TASK);
    }

    await expect(write(service, MCP_A)).rejects.toMatchObject({ status: 404 });

    expect(prisma.task.update).not.toHaveBeenCalled();
    expect(prisma.task.delete).not.toHaveBeenCalled();
    expect(audit.recordForUser).not.toHaveBeenCalled();
  });
});


describe.each([['update', update], ['overwriting create', overwrite]])('TasksService %s and closing', (_name, write) => {

  it.each(['done', 'cancelled'])('%s frees the reservation in the same update', async (status) => {

    const { service, prisma } = buildCreateService(RESERVED_TASK);

    await write(service, MCP_A, status);

    expect(prisma.task.update).toHaveBeenCalledOnce();
    expect(prisma.task.update.mock.calls[0][0].data).toMatchObject({ status, ...FREED });
  });


  it.each([undefined, 'todo', 'in_progress', 'blocked'])('status %s does not touch the reservation', async (status) => {

    const { service, prisma } = buildCreateService(RESERVED_TASK);

    await write(service, MCP_A, status);

    const { data } = prisma.task.update.mock.calls[0][0];
    expect(Object.keys(data).filter((key) => key.startsWith('reserved'))).toEqual([]);
  });
});
