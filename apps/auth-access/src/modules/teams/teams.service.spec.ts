import { describe, expect, it, vi } from 'vitest';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { TeamsService } from './teams.service';


const TEAM = { id: `c${'a'.repeat(24)}`, slug: 'team-one', name: 'Team one' };


// `role`: the active role of the caller in TEAM, null without an active membership.
function setup(role: string | null, { projects = 0, agentConfigs = 0 } = {}) {

  const membership = role && { id: 'm1', teamId: TEAM.id, userId: 'caller', role, status: 'active', team: TEAM };

  // The two clients share no mock: a call through the wrong one is visible.
  const tx = {
    $queryRaw: vi.fn(async (_sql: TemplateStringsArray, ..._values: unknown[]) => []),
    team: { delete: vi.fn(async (_args: unknown) => TEAM) },
    teamMembership: {
      findUnique: vi.fn(async (_args: unknown) => membership),
      deleteMany: vi.fn(async (_args: unknown) => ({ count: 1 })),
    },
    projectGrant: { deleteMany: vi.fn(async (_args: unknown) => ({ count: 1 })) },
    project: { count: vi.fn(async (_args: unknown) => projects) },
    agentConfig: { count: vi.fn(async (_args: unknown) => agentConfigs) },
  };
  const prisma = {
    team: {
      create: vi.fn(async (_args: unknown) => TEAM),
      findMany: vi.fn(async (_args: unknown) => [TEAM]),
      update: vi.fn(async (_args: unknown) => TEAM),
    },
    teamMembership: {
      findFirst: vi.fn(async (_args: unknown) => membership),
      findUnique: vi.fn(async (_args: unknown) => membership),
    },
    $transaction: vi.fn(async (cb: (client: typeof tx) => unknown) => cb(tx)),
  };

  return { prisma, tx, service: new TeamsService(prisma as never) };
}


function expectNoWrite({ prisma, tx }: ReturnType<typeof setup>) {

  expect(prisma.team.update).not.toHaveBeenCalled();
  expect(tx.team.delete).not.toHaveBeenCalled();
  expect(tx.teamMembership.deleteMany).not.toHaveBeenCalled();
  expect(tx.projectGrant.deleteMany).not.toHaveBeenCalled();
}


describe('TeamsService', () => {

  it('create makes the caller an active admin in the same write', async () => {

    const { prisma, service } = setup(null);

    await service.create({ name: 'n', slug: 's' }, 'caller');

    expect(prisma.team.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: 'n',
        slug: 's',
        memberships: { create: { userId: 'caller', role: 'admin', status: 'active' } },
      }),
    });
  });


  it('findAll lists the teams where the caller is an active member', async () => {

    const { prisma, service } = setup('member');

    await service.findAll('caller');

    expect(prisma.team.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { memberships: { some: { userId: 'caller', status: 'active' } } },
    }));
  });


  it.each([['id', TEAM.id], ['slug', TEAM.slug]])('findOne by %s accepts an active member', async (field, value) => {

    const { prisma, service } = setup('member');

    await expect(service.findOne(value, 'caller')).resolves.toBe(TEAM);
    expect(prisma.teamMembership.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: 'caller', status: 'active', team: { [field]: value } },
    }));
  });


  it('findOne answers 403 without an active membership', async () => {

    await expect(setup(null).service.findOne(TEAM.id, 'caller')).rejects.toBeInstanceOf(ForbiddenException);
  });


  it.each([['a non-member', null], ['a plain member', 'member']])('update and delete refuse %s', async (_name, role) => {

    const ctx = setup(role);

    await expect(ctx.service.update(TEAM.slug, { name: 'n' }, 'caller')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(ctx.service.delete(TEAM.slug, 'caller')).rejects.toBeInstanceOf(ForbiddenException);
    expectNoWrite(ctx);
  });


  it('update and delete accept a team admin', async () => {

    const { prisma, tx, service } = setup('admin');

    await service.update(TEAM.slug, { name: 'n' }, 'caller');
    await service.delete(TEAM.slug, 'caller');

    expect(prisma.team.update).toHaveBeenCalledWith({ where: { id: TEAM.id }, data: { name: 'n' } });
    expect(tx.team.delete).toHaveBeenCalledWith({ where: { id: TEAM.id } });
  });


  it('delete removes only the project grants given to the team', async () => {

    const { tx, service } = setup('admin');

    await service.delete(TEAM.slug, 'caller');

    expect(tx.projectGrant.deleteMany.mock.calls).toEqual([[{ where: { subjectType: 'team', subjectId: TEAM.id } }]]);
  });


  it.each([
    ['projects', { projects: 1 }],
    ['agent configs', { agentConfigs: 1 }],
  ])('delete: 409 when the team owns %s', async (_name, owned) => {

    const ctx = setup('admin', owned);

    await expect(ctx.service.delete(TEAM.id, 'caller')).rejects.toBeInstanceOf(ConflictException);
    expectNoWrite(ctx);
  });


  it('delete: lock, admin check, counts, grants, memberships, team', async () => {

    const { prisma, tx, service } = setup('admin');

    await service.delete(TEAM.slug, 'caller');

    const [sql, ...values] = tx.$queryRaw.mock.calls[0]!;
    const order = [
      prisma.$transaction,
      tx.$queryRaw,
      tx.teamMembership.findUnique,
      tx.project.count,
      tx.agentConfig.count,
      tx.projectGrant.deleteMany,
      tx.teamMembership.deleteMany,
      tx.team.delete,
    ].map((mock) => mock.mock.invocationCallOrder[0]!);

    expect(sql.join('?')).toContain('FOR UPDATE');
    expect(values).toEqual([TEAM.id]);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
});
