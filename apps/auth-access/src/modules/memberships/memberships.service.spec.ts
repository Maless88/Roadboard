import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { MembershipsController } from './memberships.controller';
import { MembershipsService } from './memberships.service';


interface Row { id: string; teamId: string; userId: string; role: string; status: string }

interface Where { id?: string; teamId_userId?: { teamId: string; userId: string } }


function row(userId: string, role = 'member', status = 'active'): Row {

  return { id: `m-${userId}`, teamId: 't1', userId, role, status };
}


// `otherAdmins`: active admins of the team besides the target.
function setup(rows: Row[], otherAdmins = 1) {

  function matches(r: Row, { id, teamId_userId: pair }: Where): boolean {

    return pair ? r.teamId === pair.teamId && r.userId === pair.userId : r.id === id;
  }


  async function findUnique({ where }: { where: Where }) {

    return rows.find((r) => matches(r, where)) ?? null;
  }


  // The two clients share no mock: a call through the wrong one is visible.
  const tx = {
    $queryRaw: vi.fn(async (_sql: TemplateStringsArray, ..._values: unknown[]): Promise<unknown[]> => []),
    teamMembership: {
      findUnique: vi.fn(findUnique),
      count: vi.fn(async (_args: unknown) => otherAdmins),
      update: vi.fn(async ({ data }: { data: unknown }) => data),
      delete: vi.fn(async (_args: unknown) => ({})),
    },
  };
  const prisma = {
    teamMembership: {
      findUnique: vi.fn(findUnique),
      findMany: vi.fn(async () => rows),
      create: vi.fn(async ({ data }: { data: unknown }) => data),
    },
    $transaction: vi.fn(async (cb: (client: typeof tx) => unknown) => cb(tx)),
  };

  return { rows, prisma, tx, service: new MembershipsService(prisma as never) };
}


function expectNoWrite({ prisma, tx }: ReturnType<typeof setup>) {

  expect(prisma.teamMembership.create).not.toHaveBeenCalled();
  expect(tx.teamMembership.update).not.toHaveBeenCalled();
  expect(tx.teamMembership.delete).not.toHaveBeenCalled();
}


const NOT_ADMINS: Array<[string, Row[]]> = [
  ['a stranger', []],
  ['a plain member', [row('caller')]],
  ['an inactive admin', [row('caller', 'admin', 'inactive')]],
];
const NOT_MEMBERS: Array<[string, Row[]]> = [
  ['a stranger', []],
  ['an inactive member', [row('caller', 'member', 'inactive')]],
];


describe('MembershipsService', () => {

  describe('create', () => {

    it.each(NOT_ADMINS)('refuses %s', async (_name, rows) => {

      const ctx = setup(rows);

      await expect(ctx.service.create({ teamId: 't1', userId: 'u2' }, 'caller')).rejects.toBeInstanceOf(ForbiddenException);
      expectNoWrite(ctx);
    });


    it('lets a team admin add a member', async () => {

      const { prisma, service } = setup([row('caller', 'admin')]);

      await service.create({ teamId: 't1', userId: 'u2' }, 'caller');

      expect(prisma.teamMembership.create).toHaveBeenCalledOnce();
      expect(prisma.teamMembership.create.mock.calls[0]![0].data).toMatchObject({ teamId: 't1', userId: 'u2' });
    });
  });


  describe('list', () => {

    it.each(NOT_MEMBERS)('by team: refuses %s', async (_name, rows) => {

      const { prisma, service } = setup(rows);

      await expect(service.findByTeam('t1', { userId: 'caller', sessionId: 's' })).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.teamMembership.findMany).not.toHaveBeenCalled();
    });


    it('by team: accepts a member with a session, not with an MCP key', async () => {

      const { service, rows } = setup([row('caller')]);

      await expect(service.findByTeam('t1', { userId: 'caller', sessionId: 's' })).resolves.toBe(rows);
      await expect(service.findByTeam('t1', { userId: 'caller' })).rejects.toBeInstanceOf(ForbiddenException);
    });


    it('by user: accepts only the caller', async () => {

      const { service, rows } = setup([row('caller')]);

      await expect(service.findByUser('caller', 'caller')).resolves.toBe(rows);
      await expect(service.findByUser('u2', 'caller')).rejects.toBeInstanceOf(ForbiddenException);
    });
  });


  describe.each([
    ['update', (s: MembershipsService, id: string) => s.update(id, { role: 'member' }, 'caller')],
    ['delete', (s: MembershipsService, id: string) => s.delete(id, 'caller')],
  ] as const)('%s', (operation, run) => {

    it('answers 404 for an unknown membership, without a transaction', async () => {

      const ctx = setup([row('caller', 'admin')]);

      await expect(run(ctx.service, 'unknown')).rejects.toBeInstanceOf(NotFoundException);
      expect(ctx.prisma.$transaction).not.toHaveBeenCalled();
      expectNoWrite(ctx);
    });


    it('answers 404 when the membership is gone after the lock', async () => {

      const ctx = setup([row('caller', 'admin'), row('u2')]);

      ctx.tx.$queryRaw.mockImplementation(async () => ctx.rows.splice(1));

      await expect(run(ctx.service, 'm-u2')).rejects.toBeInstanceOf(NotFoundException);
      expectNoWrite(ctx);
    });


    it.each(NOT_ADMINS)('refuses %s on another member', async (_name, rows) => {

      const ctx = setup([...rows, row('u2')]);

      await expect(run(ctx.service, 'm-u2')).rejects.toBeInstanceOf(ForbiddenException);
      expectNoWrite(ctx);
    });


    it('refuses a caller whose admin role is gone after the lock', async () => {

      const ctx = setup([row('caller', 'admin'), row('u2')]);

      ctx.tx.$queryRaw.mockImplementation(async () => ctx.rows.splice(0, 1, row('caller')));

      await expect(run(ctx.service, 'm-u2')).rejects.toBeInstanceOf(ForbiddenException);
      expectNoWrite(ctx);
    });


    it('lets a team admin act on another member', async () => {

      const { tx, service } = setup([row('caller', 'admin'), row('u2')]);

      await run(service, 'm-u2');

      expect(tx.teamMembership[operation]).toHaveBeenCalledOnce();
    });


    it('409 for the last active admin', async () => {

      const ctx = setup([row('caller', 'admin')], 0);

      await expect(run(ctx.service, 'm-caller')).rejects.toBeInstanceOf(ConflictException);
      expectNoWrite(ctx);
      expect(ctx.tx.teamMembership.count).toHaveBeenCalledWith({
        where: { teamId: 't1', id: { not: 'm-caller' }, role: 'admin', status: 'active', user: { status: 'active' } },
      });
    });


    it('accepts an admin when another active admin remains', async () => {

      const { tx, service } = setup([row('caller', 'admin')], 1);

      await run(service, 'm-caller');

      expect(tx.teamMembership[operation]).toHaveBeenCalledOnce();
    });


    it('the transaction locks the team row, then reads, checks and writes', async () => {

      const { prisma, tx, service } = setup([row('caller', 'admin'), row('u2', 'admin')]);

      await run(service, 'm-u2');

      const [sql, ...values] = tx.$queryRaw.mock.calls[0]!;
      const { findUnique, count, [operation]: write } = tx.teamMembership;
      const order = [prisma.$transaction, tx.$queryRaw, findUnique, count, write].flatMap((mock) => mock.mock.invocationCallOrder);

      expect(sql.join('?')).toContain('FOR UPDATE');
      expect(values).toEqual(['t1']);
      // Target and caller inside the transaction; only the team id of the target before it.
      expect(findUnique).toHaveBeenCalledTimes(2);
      expect(prisma.teamMembership.findUnique).toHaveBeenCalledOnce();
      expect(order).toHaveLength(6);
      expect(order).toEqual([...order].sort((a, b) => a - b));
    });
  });


  it('update: 409 when the last active admin would become inactive', async () => {

    const ctx = setup([row('caller', 'admin')], 0);

    await expect(ctx.service.update('m-caller', { status: 'inactive' }, 'caller')).rejects.toBeInstanceOf(ConflictException);
    expectNoWrite(ctx);
  });


  it('update: accepts a change that keeps the last admin', async () => {

    const { tx, service } = setup([row('caller', 'admin')], 0);

    await service.update('m-caller', { role: 'admin', status: 'active' }, 'caller');

    expect(tx.teamMembership.update).toHaveBeenCalledOnce();
  });


  it('update: refuses a member raising its own role', async () => {

    const ctx = setup([row('caller')]);

    await expect(ctx.service.update('m-caller', { role: 'admin' }, 'caller')).rejects.toBeInstanceOf(ForbiddenException);
    expectNoWrite(ctx);
  });


  it.each(['active', 'inactive'])('delete: a member with status %s can leave', async (status) => {

    const { tx, service } = setup([row('caller', 'member', status)], 0);

    await service.delete('m-caller', 'caller');

    expect(tx.teamMembership.delete).toHaveBeenCalledOnce();
  });
});


describe('MembershipsController.find', () => {

  // Async wrapper: the 400 is thrown before a promise exists.
  async function find(query: { teamId?: string; userId?: string }) {

    const { service } = setup([row('caller')]);

    return new MembershipsController(service).find(query as never, { userId: 'caller', sessionId: 's' });
  }


  it('answers 400 without a filter', async () => {

    await expect(find({})).rejects.toBeInstanceOf(BadRequestException);
  });


  it('uses the team filter when both are present', async () => {

    await expect(find({ teamId: 't1', userId: 'u2' })).resolves.toHaveLength(1);
  });
});
