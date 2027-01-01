import { ConflictException, ForbiddenException } from '@nestjs/common';
import { ProjectsService } from './projects.service';
import type { AuthUser } from '../../common/auth-user';


const MOCK_USER: AuthUser = {
  userId: 'u1',
  username: 'tester',
  displayName: 'Tester',
  sessionId: 'sess',
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  source: 'web',
};


function makePrisma() {
  return {
    project: {
      create: vi.fn().mockResolvedValue({
        id: 'p1', name: 'demo', slug: 'demo', status: 'active',
        ownerTeamId: 't1', ownerUserId: 'u1',
      }),
      findUnique: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    projectGrant: { create: vi.fn().mockResolvedValue({}) },
    projectUserArchive: { upsert: vi.fn(), deleteMany: vi.fn() },
    team: { findUnique: vi.fn() },
    teamMembership: { findFirst: vi.fn().mockResolvedValue({ id: 'm1' }) },
  };
}


let fetchMock: ReturnType<typeof vi.fn>;


beforeEach(() => {
  fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ allowed: true }) });
  vi.stubGlobal('fetch', fetchMock);
});


afterEach(() => {
  vi.unstubAllGlobals();
});


describe('ProjectsService audit coverage', () => {

  it('create emits project.created via auditService.recordForUser', async () => {

    const prisma = makePrisma();
    const audit = { recordForUser: vi.fn().mockResolvedValue({ id: 'evt' }) };
    const service = new ProjectsService(prisma as never, audit as never);

    await service.create(
      { name: 'demo', slug: 'demo', ownerTeamId: 't1', status: 'active' } as never,
      MOCK_USER,
    );

    expect(audit.recordForUser).toHaveBeenCalledWith(
      MOCK_USER,
      'project.created',
      'project',
      'p1',
      'p1',
      expect.objectContaining({ name: 'demo', slug: 'demo', ownerTeamId: 't1' }),
    );
  });


  it('archiveForUser emits project.archived with scope=per_user', async () => {

    const prisma = makePrisma();
    prisma.project.findUnique.mockResolvedValue({ id: 'p1' });
    prisma.projectUserArchive.upsert.mockResolvedValue({});
    const audit = { recordForUser: vi.fn().mockResolvedValue({ id: 'evt' }) };
    const service = new ProjectsService(prisma as never, audit as never);

    await service.archiveForUser('p1', MOCK_USER);

    expect(audit.recordForUser).toHaveBeenCalledWith(
      MOCK_USER,
      'project.archived',
      'project',
      'p1',
      'p1',
      { scope: 'per_user' },
    );
  });


  it('delete emits project.deleted with name/slug snapshot', async () => {

    const prisma = makePrisma();
    prisma.project.findUnique.mockResolvedValue({
      id: 'p1', name: 'demo', slug: 'demo', ownerUserId: 'u1',
    });
    prisma.project.delete.mockResolvedValue({ id: 'p1' });
    const audit = { recordForUser: vi.fn().mockResolvedValue({ id: 'evt' }) };
    const service = new ProjectsService(prisma as never, audit as never);

    await service.delete('p1', MOCK_USER);

    expect(audit.recordForUser).toHaveBeenCalledWith(
      MOCK_USER,
      'project.deleted',
      'project',
      'p1',
      'p1',
      expect.objectContaining({ name: 'demo' }),
    );
  });
});


describe('ProjectsService.create with client-provided id', () => {

  it('new row preserves the two grant creations and passes the id', async () => {

    const prisma = makePrisma();
    prisma.project.findUnique.mockResolvedValue(null);
    const audit = { recordForUser: vi.fn().mockResolvedValue({ id: 'evt' }) };
    const service = new ProjectsService(prisma as never, audit as never);

    await service.create(
      { id: 'proj-1', name: 'demo', slug: 'demo', ownerTeamId: 't1', status: 'active' } as never,
      MOCK_USER,
    );

    expect(prisma.project.create).toHaveBeenCalledOnce();
    const data = prisma.project.create.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.id).toBe('proj-1');
    // owner-team grant + calling-user grant
    expect(prisma.projectGrant.create).toHaveBeenCalledTimes(2);
    expect(prisma.project.update).not.toHaveBeenCalled();
  });


  it('existing row updates without re-creating grants', async () => {

    const prisma = makePrisma();
    prisma.project.findUnique.mockResolvedValue({ id: 'proj-1', ownerTeamId: 't1' });
    prisma.project.update.mockResolvedValue({ id: 'proj-1', name: 'demo', slug: 'demo', status: 'active' });
    const audit = { recordForUser: vi.fn().mockResolvedValue({ id: 'evt' }) };
    const service = new ProjectsService(prisma as never, audit as never);

    await service.create(
      { id: 'proj-1', name: 'demo', slug: 'demo', ownerTeamId: 't1', status: 'active' } as never,
      MOCK_USER,
    );

    expect(prisma.project.update).toHaveBeenCalledOnce();
    expect(prisma.project.create).not.toHaveBeenCalled();
    expect(prisma.projectGrant.create).not.toHaveBeenCalled();
  });


  it('rejects with 409 when the id belongs to a different owner team', async () => {

    const prisma = makePrisma();
    prisma.project.findUnique.mockResolvedValue({ id: 'proj-1', ownerTeamId: 'other-team' });
    const audit = { recordForUser: vi.fn().mockResolvedValue({ id: 'evt' }) };
    const service = new ProjectsService(prisma as never, audit as never);

    await expect(
      service.create(
        { id: 'proj-1', name: 'demo', slug: 'demo', ownerTeamId: 't1', status: 'active' } as never,
        MOCK_USER,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(prisma.project.create).not.toHaveBeenCalled();
    expect(prisma.project.update).not.toHaveBeenCalled();
  });
});


describe('ProjectsService caller checks', () => {

  const NEW_PROJECT = { name: 'demo', slug: 'demo', status: 'active' };
  const EXISTING = {
    id: 'proj-1', ownerTeamId: 't1', name: 'demo', slug: 'demo', status: 'active', createdAt: new Date('2026-01-01'),
  };


  function setup(existing: typeof EXISTING | null = null) {

    const prisma = makePrisma();
    prisma.project.findUnique.mockResolvedValue(existing);
    prisma.project.update.mockResolvedValue(EXISTING);
    prisma.team.findUnique.mockResolvedValue({ id: 't1' });
    const audit = { recordForUser: vi.fn().mockResolvedValue({ id: 'evt' }) };

    return { prisma, audit, service: new ProjectsService(prisma as never, audit as never) };
  }


  // The row is returned unless the query filters on a different status.
  function withMembership(prisma: ReturnType<typeof makePrisma>, status: string | null) {
    prisma.teamMembership.findFirst.mockImplementation(async ({ where }: { where: { status?: string } }) =>
      (status !== null && (where.status === undefined || where.status === status) ? { id: 'm1' } : null));
  }


  function expectNoWrite({ prisma, audit }: ReturnType<typeof setup>) {
    expect(prisma.project.create).not.toHaveBeenCalled();
    expect(prisma.project.update).not.toHaveBeenCalled();
    expect(prisma.projectGrant.create).not.toHaveBeenCalled();
    expect(audit.recordForUser).not.toHaveBeenCalled();
  }


  describe.each([
    ['ownerTeamId', { ownerTeamId: 't1' }],
    ['ownerTeamSlug', { ownerTeamSlug: 'team-one' }],
  ])('create by %s', (_field, team) => {

    it.each([['non-member', null], ['inactive member', 'inactive']])('%s: 403 and no write', async (_name, status) => {

      const ctx = setup();
      withMembership(ctx.prisma, status);

      await expect(ctx.service.create({ ...NEW_PROJECT, ...team } as never, MOCK_USER))
        .rejects.toBeInstanceOf(ForbiddenException);

      expectNoWrite(ctx);
    });


    it('active member: creates the project and both grants', async () => {

      const { prisma, service } = setup();
      withMembership(prisma, 'active');

      await service.create({ ...NEW_PROJECT, ...team } as never, MOCK_USER);

      expect(prisma.teamMembership.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { teamId: 't1', userId: 'u1', status: 'active' } }),
      );
      expect(prisma.project.create).toHaveBeenCalledOnce();
      expect(prisma.projectGrant.create.mock.calls.map(([arg]) => arg.data)).toEqual([
        { projectId: 'p1', subjectType: 'team', subjectId: 't1', grantType: 'project.admin', grantedByUserId: 'u1' },
        { projectId: 'p1', subjectType: 'user', subjectId: 'u1', grantType: 'project.admin', grantedByUserId: 'u1' },
      ]);
    });
  });


  describe.each([['same', 't1'], ['different', 't2']])('create on an existing id, %s owner team', (_name, ownerTeamId) => {

    it.each([
      ['grant denied', () => fetchMock.mockResolvedValue({ ok: true, json: async () => ({ allowed: false }) })],
      ['non-boolean answer', () => fetchMock.mockResolvedValue({ ok: true, json: async () => ({ allowed: 'false' }) })],
      ['non-2xx answer', () => fetchMock.mockResolvedValue({ ok: false, json: async () => ({ allowed: true }) })],
      ['service unreachable', () => fetchMock.mockRejectedValue(new Error('unreachable'))],
    ])('%s: 403 and no write', async (_case, arrange) => {

      arrange();
      const ctx = setup(EXISTING);

      await expect(ctx.service.create({ ...NEW_PROJECT, id: 'proj-1', ownerTeamId } as never, MOCK_USER))
        .rejects.toBeInstanceOf(ForbiddenException);

      expectNoWrite(ctx);
    });
  });


  it('create on an existing id with project.write updates without team membership', async () => {

    const { prisma, service } = setup(EXISTING);
    withMembership(prisma, null);

    await service.create({ ...NEW_PROJECT, id: 'proj-1', ownerTeamId: 't1' } as never, MOCK_USER, 'Bearer caller-credential');

    expect(prisma.project.update).toHaveBeenCalledOnce();
    expect(prisma.project.update.mock.calls[0][0].where).toEqual({ id: 'proj-1', createdAt: EXISTING.createdAt });
    expect(prisma.projectGrant.create).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][1]).toEqual({ headers: { authorization: 'Bearer caller-credential' } });
    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.pathname).toBe('/grants/check');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      projectId: 'proj-1', subjectType: 'user', subjectId: 'u1', grantType: 'project.write',
    });
  });


  it.each([['P2025', true], ['P2002', false]])('create on an existing id, update fails with %s', async (code, conflict) => {

    const { prisma, audit, service } = setup(EXISTING);
    const failure = Object.assign(new Error('update failed'), { code });
    prisma.project.update.mockRejectedValue(failure);

    const error = await service.create({ ...NEW_PROJECT, id: 'proj-1', ownerTeamId: 't1' } as never, MOCK_USER)
      .catch((e: unknown) => e);

    if (conflict) {
      expect(error).toBeInstanceOf(ConflictException);
    } else {
      expect(error).toBe(failure);
    }

    expect(prisma.project.create).not.toHaveBeenCalled();
    expect(audit.recordForUser).not.toHaveBeenCalled();
  });


  it('update to another team: non-member gets 403 and no write', async () => {

    const ctx = setup(EXISTING);
    withMembership(ctx.prisma, null);

    await expect(ctx.service.update('proj-1', { ownerTeamId: 't2' }, MOCK_USER))
      .rejects.toBeInstanceOf(ForbiddenException);

    expectNoWrite(ctx);
  });


  it('update to another team: active member of that team succeeds', async () => {

    const { prisma, service } = setup(EXISTING);

    await service.update('proj-1', { ownerTeamId: 't2' }, MOCK_USER);

    expect(prisma.teamMembership.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { teamId: 't2', userId: 'u1', status: 'active' } }),
    );
    expect(prisma.project.update).toHaveBeenCalledOnce();
    expect(prisma.project.update.mock.calls[0][0].data.ownerTeamId).toBe('t2');
  });


  it('update with the same team leaves the team out of the write and the audit', async () => {

    const { prisma, audit, service } = setup(EXISTING);
    prisma.project.update.mockResolvedValue({ ...EXISTING, name: 'renamed', ownerTeamId: 't3' });

    await service.update('proj-1', { name: 'renamed', ownerTeamId: 't1' }, MOCK_USER);

    const { data } = prisma.project.update.mock.calls[0][0];
    expect(data.name).toBe('renamed');
    expect(data.ownerTeamId).toBeUndefined();
    expect(audit.recordForUser).toHaveBeenCalledOnce();
    expect(audit.recordForUser.mock.calls[0][5]).toEqual({ changed: { name: { from: 'demo', to: 'renamed' } } });
  });


  it.each([['same team', { ownerTeamId: 't1' }], ['no team', { name: 'renamed' }]])(
    'update with %s does not query membership',
    async (_name, dto) => {

      const { prisma, service } = setup(EXISTING);

      await service.update('proj-1', dto, MOCK_USER);

      expect(prisma.project.update).toHaveBeenCalledOnce();
      expect(prisma.teamMembership.findFirst).not.toHaveBeenCalled();
    },
  );


  it('without a user, create and update run no check', async () => {

    const fresh = setup();
    const existing = setup(EXISTING);

    await fresh.service.create({ ...NEW_PROJECT, ownerTeamId: 't1' } as never);
    await existing.service.create({ ...NEW_PROJECT, id: 'proj-1', ownerTeamId: 't1' } as never);
    await existing.service.update('proj-1', { ownerTeamId: 't2' });

    expect(fresh.prisma.project.create).toHaveBeenCalledOnce();
    expect(existing.prisma.project.update).toHaveBeenCalledTimes(2);
    expect(fresh.prisma.teamMembership.findFirst).not.toHaveBeenCalled();
    expect(existing.prisma.teamMembership.findFirst).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
