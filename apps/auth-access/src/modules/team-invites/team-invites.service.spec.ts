import { describe, it, expect, beforeEach, vi } from 'vitest';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { TeamMembershipRole, TeamMembershipStatus, TeamInviteStatus } from '@roadboard/domain';
import { TeamInvitesService } from './team-invites.service';


type Mock<T> = ReturnType<typeof vi.fn>;


function makePrisma() {

  const teamInvite = {
    create: vi.fn(),
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
  };

  const teamMembership = { findUnique: vi.fn() };
  const team = { findUnique: vi.fn() };
  const user = { findUnique: vi.fn() };

  // The transaction client shares no mock with the plain one: a call through the wrong one is visible.
  const tx = {
    $queryRaw: vi.fn(),
    teamInvite: { findUnique: vi.fn(), update: vi.fn() },
    teamMembership: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), count: vi.fn() },
  };

  const $transaction = vi.fn(async (cb: (client: typeof tx) => unknown) => cb(tx));

  return { prisma: { teamInvite, teamMembership, team, user, $transaction }, tx };
}


function adminMembership() {
  return {
    id: 'm-admin', teamId: 't1', userId: 'u-admin',
    role: TeamMembershipRole.ADMIN, status: TeamMembershipStatus.ACTIVE,
  };
}


describe('TeamInvitesService', () => {

  let prisma: ReturnType<typeof makePrisma>['prisma'];
  let tx: ReturnType<typeof makePrisma>['tx'];
  let svc: TeamInvitesService;

  beforeEach(() => {

    ({ prisma, tx } = makePrisma());
    svc = new TeamInvitesService(prisma as never);
  });


  describe('create', () => {

    it('rejects non-admin users', async () => {

      prisma.teamMembership.findUnique.mockResolvedValue({
        ...adminMembership(), role: TeamMembershipRole.MEMBER,
      });

      await expect(
        svc.create('t1', 'u1', { email: 'x@y.z' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });


    it('rejects when team does not exist', async () => {

      prisma.teamMembership.findUnique.mockResolvedValue(adminMembership());
      prisma.team.findUnique.mockResolvedValue(null);

      await expect(
        svc.create('t1', 'u-admin', { email: 'x@y.z' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });


    it('rejects if email already belongs to an active member', async () => {

      prisma.teamMembership.findUnique
        .mockResolvedValueOnce(adminMembership())
        .mockResolvedValueOnce({ status: TeamMembershipStatus.ACTIVE });
      prisma.team.findUnique.mockResolvedValue({ id: 't1' });
      prisma.user.findUnique.mockResolvedValue({ id: 'u-existing', email: 'x@y.z' });

      await expect(
        svc.create('t1', 'u-admin', { email: 'X@Y.Z' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });


    describe('with a current pending invite for the address', () => {

      const existing = {
        id: 'inv1', teamId: 't1', email: 'x@y.z', role: TeamMembershipRole.MEMBER, status: TeamInviteStatus.PENDING,
      };


      beforeEach(() => {

        prisma.teamMembership.findUnique.mockResolvedValue(adminMembership());
        prisma.team.findUnique.mockResolvedValue({ id: 't1' });
        prisma.user.findUnique.mockResolvedValue(null);
        prisma.teamInvite.findFirst.mockResolvedValue(existing);
      });


      it('same role: returns it', async () => {

        await expect(svc.create('t1', 'u-admin', { email: 'x@y.z' })).resolves.toBe(existing);
        expect(prisma.teamInvite.create).not.toHaveBeenCalled();
      });


      it('different role: 409 that asks to revoke it, nothing created', async () => {

        const result = svc.create('t1', 'u-admin', { email: 'x@y.z', role: TeamMembershipRole.ADMIN });

        await expect(result).rejects.toBeInstanceOf(ConflictException);
        await expect(result).rejects.toThrow(/revoke/i);
        expect(prisma.teamInvite.create).not.toHaveBeenCalled();
      });


      it('looks only for pending invites that are not expired', async () => {

        const before = Date.now();

        await svc.create('t1', 'u-admin', { email: 'x@y.z' });

        const { where } = prisma.teamInvite.findFirst.mock.calls[0]![0];

        expect(where).toEqual({
          teamId: 't1', email: 'x@y.z', status: TeamInviteStatus.PENDING, expiresAt: { gt: expect.any(Date) },
        });
        expect(where.expiresAt.gt.getTime()).toBeGreaterThanOrEqual(before);
        expect(where.expiresAt.gt.getTime()).toBeLessThanOrEqual(Date.now());
      });
    });


    it('creates a new invite with normalized email', async () => {

      prisma.teamMembership.findUnique.mockResolvedValue(adminMembership());
      prisma.team.findUnique.mockResolvedValue({ id: 't1' });
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.teamInvite.findFirst.mockResolvedValue(null);
      prisma.teamInvite.create.mockImplementation(async ({ data }: any) => ({ id: 'new', ...data }));

      const result = await svc.create('t1', 'u-admin', { email: 'X@Y.Z ', expiresInDays: 14 });

      const call = (prisma.teamInvite.create as Mock<unknown>).mock.calls[0][0] as any;
      expect(call.data.email).toBe('x@y.z');
      expect(call.data.teamId).toBe('t1');
      expect(call.data.invitedByUserId).toBe('u-admin');
      expect(call.data.token).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(call.data.expiresAt.getTime()).toBeGreaterThan(Date.now() + 13 * 86400 * 1000);
      expect(result.email).toBe('x@y.z');
    });
  });


  describe('accept', () => {

    it('rejects when invite not found', async () => {

      prisma.teamInvite.findUnique.mockResolvedValue(null);

      await expect(svc.accept('tok', 'u1')).rejects.toBeInstanceOf(NotFoundException);
    });


    it('rejects when invite is not pending', async () => {

      prisma.teamInvite.findUnique.mockResolvedValue({
        id: 'i', status: TeamInviteStatus.REVOKED, expiresAt: new Date(Date.now() + 1000),
      });

      await expect(svc.accept('tok', 'u1')).rejects.toBeInstanceOf(BadRequestException);
    });


    it('marks expired and rejects when past expiresAt', async () => {

      prisma.teamInvite.findUnique.mockResolvedValue({
        id: 'i', status: TeamInviteStatus.PENDING, expiresAt: new Date(Date.now() - 1000),
      });

      await expect(svc.accept('tok', 'u1')).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.teamInvite.update).toHaveBeenCalledWith(expect.objectContaining({
        data: { status: TeamInviteStatus.EXPIRED },
      }));
    });


    it('rejects when user email does not match invite email', async () => {

      prisma.teamInvite.findUnique.mockResolvedValue({
        id: 'i', teamId: 't1', email: 'a@b.c', role: 'member',
        status: TeamInviteStatus.PENDING, expiresAt: new Date(Date.now() + 60_000),
      });
      prisma.user.findUnique.mockResolvedValue({ id: 'u1', email: 'other@x.y' });

      await expect(svc.accept('tok', 'u1')).rejects.toBeInstanceOf(ForbiddenException);
    });


    it('creates membership and marks invite accepted on happy path', async () => {

      const invite = {
        id: 'i', teamId: 't1', email: 'a@b.c', role: 'admin',
        status: TeamInviteStatus.PENDING, expiresAt: new Date(Date.now() + 60_000),
      };
      prisma.teamInvite.findUnique.mockResolvedValue(invite);
      tx.teamInvite.findUnique.mockResolvedValue(invite);
      prisma.user.findUnique.mockResolvedValue({ id: 'u1', email: 'A@B.C' });
      tx.teamMembership.findUnique.mockResolvedValue(null);
      tx.teamInvite.update.mockImplementation(async ({ data }: any) => ({ ...invite, ...data }));

      const result = await svc.accept('tok', 'u1');

      expect(tx.teamMembership.create).toHaveBeenCalledWith({
        data: {
          teamId: 't1', userId: 'u1', role: 'admin', status: TeamMembershipStatus.ACTIVE,
        },
      });
      expect(result.status).toBe(TeamInviteStatus.ACCEPTED);
      expect(result.acceptedByUserId).toBe('u1');
    });


    describe('by a current member', () => {

      const invite = {
        id: 'i', teamId: 't1', email: 'a@b.c', role: 'member',
        status: TeamInviteStatus.PENDING, expiresAt: new Date(Date.now() + 60_000),
      };


      beforeEach(() => {

        prisma.teamInvite.findUnique.mockResolvedValue(invite);
        tx.teamInvite.findUnique.mockResolvedValue(invite);
        prisma.user.findUnique.mockResolvedValue({ id: 'u-admin', email: 'a@b.c' });
        tx.teamMembership.findUnique.mockResolvedValue(adminMembership());
      });


      function expectNoWrite() {

        expect(tx.teamMembership.create).not.toHaveBeenCalled();
        expect(tx.teamMembership.update).not.toHaveBeenCalled();
        expect(tx.teamInvite.update).not.toHaveBeenCalled();
        expect(prisma.teamInvite.update).not.toHaveBeenCalled();
      }


      it('409 when the last active admin would change role, invite unchanged', async () => {

        tx.teamMembership.count.mockResolvedValue(0);

        await expect(svc.accept('tok', 'u-admin')).rejects.toBeInstanceOf(ConflictException);
        expectNoWrite();
      });


      it('accepts when another active admin remains, with the team row locked first', async () => {

        tx.teamMembership.count.mockResolvedValue(1);

        await svc.accept('tok', 'u-admin');

        const [sql, ...values] = tx.$queryRaw.mock.calls[0]!;
        const order = [
          prisma.$transaction.mock.invocationCallOrder[0]!,
          tx.$queryRaw.mock.invocationCallOrder[0]!,
          tx.teamInvite.findUnique.mock.invocationCallOrder[0]!,
          tx.teamMembership.findUnique.mock.invocationCallOrder[0]!,
          tx.teamMembership.count.mock.invocationCallOrder[0]!,
          tx.teamMembership.update.mock.invocationCallOrder[0]!,
          tx.teamInvite.update.mock.invocationCallOrder[0]!,
        ];

        expect(sql.join('?')).toContain('FOR UPDATE');
        expect(values).toEqual(['t1']);
        expect(order).toEqual([...order].sort((a, b) => a - b));
      });


      it('accepts an admin invite for the last admin', async () => {

        prisma.teamInvite.findUnique.mockResolvedValue({ ...invite, role: 'admin' });
        tx.teamInvite.findUnique.mockResolvedValue({ ...invite, role: 'admin' });
        tx.teamMembership.count.mockResolvedValue(0);

        await svc.accept('tok', 'u-admin');

        expect(tx.teamInvite.update).toHaveBeenCalledOnce();
      });


      it.each([
        ['revoked', { ...invite, status: TeamInviteStatus.REVOKED }, BadRequestException],
        ['expired', { ...invite, expiresAt: new Date(Date.now() - 1000) }, BadRequestException],
        ['gone', null, NotFoundException],
      ])('refuses an invite that is %s after the lock', async (_name, current, type) => {

        tx.teamInvite.findUnique.mockResolvedValue(current);

        await expect(svc.accept('tok', 'u-admin')).rejects.toBeInstanceOf(type);
        expectNoWrite();
      });
    });
  });


  describe('list', () => {

    it('refuses an inactive member', async () => {

      prisma.teamMembership.findUnique.mockResolvedValue({ ...adminMembership(), status: TeamMembershipStatus.INACTIVE });

      await expect(svc.list('t1', 'u-admin')).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.teamInvite.findMany).not.toHaveBeenCalled();
    });


    it('gives the token to a team admin', async () => {

      prisma.teamMembership.findUnique.mockResolvedValue(adminMembership());
      prisma.teamInvite.findMany.mockResolvedValue([{ id: 'i', email: 'a@b.c', token: 'tok' }]);

      await expect(svc.list('t1', 'u-admin')).resolves.toEqual([{ id: 'i', email: 'a@b.c', token: 'tok' }]);
    });


    it('gives a plain member the rows without the token key', async () => {

      prisma.teamMembership.findUnique.mockResolvedValue({ ...adminMembership(), role: TeamMembershipRole.MEMBER });
      prisma.teamInvite.findMany.mockResolvedValue([{ id: 'i', email: 'a@b.c', token: 'tok' }]);

      await expect(svc.list('t1', 'u1')).resolves.toStrictEqual([{ id: 'i', email: 'a@b.c' }]);
      expect(prisma.teamMembership.findUnique).toHaveBeenCalledOnce();
    });
  });


  describe('revoke', () => {

    const invite = { id: 'i', teamId: 't1', status: TeamInviteStatus.PENDING };


    beforeEach(() => {

      prisma.teamInvite.findUnique.mockResolvedValue(invite);
      prisma.teamMembership.findUnique.mockResolvedValue(adminMembership());
      tx.teamInvite.findUnique.mockResolvedValue(invite);
      tx.teamMembership.findUnique.mockResolvedValue(adminMembership());
    });


    function expectNoWrite() {

      expect(tx.teamInvite.update).not.toHaveBeenCalled();
      expect(prisma.teamInvite.update).not.toHaveBeenCalled();
    }


    it('404 for an unknown invite', async () => {

      prisma.teamInvite.findUnique.mockResolvedValue(null);

      await expect(svc.revoke('i', 'u-admin')).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });


    it('403 when the caller is no longer a team admin after the lock', async () => {

      tx.teamMembership.findUnique.mockResolvedValue({ ...adminMembership(), role: TeamMembershipRole.MEMBER });

      await expect(svc.revoke('i', 'u-admin')).rejects.toBeInstanceOf(ForbiddenException);
      expectNoWrite();
    });


    it.each([
      ['accepted', { ...invite, status: TeamInviteStatus.ACCEPTED }, BadRequestException],
      ['gone', null, NotFoundException],
    ])('refuses an invite that is %s after the lock', async (_name, current, type) => {

      tx.teamInvite.findUnique.mockResolvedValue(current);

      await expect(svc.revoke('i', 'u-admin')).rejects.toBeInstanceOf(type);
      expectNoWrite();
    });


    it('marks the invite as revoked, with the team row locked before the second read', async () => {

      await svc.revoke('i', 'u-admin');

      const [sql, ...values] = tx.$queryRaw.mock.calls[0]!;
      const order = [
        tx.$queryRaw,
        tx.teamInvite.findUnique,
        tx.teamMembership.findUnique,
        tx.teamInvite.update,
      ].map((mock) => mock.mock.invocationCallOrder[0]!);

      expect(sql.join('?')).toContain('FOR UPDATE');
      expect(values).toEqual(['t1']);
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(tx.teamInvite.update).toHaveBeenCalledWith({
        where: { id: 'i' },
        data: { status: TeamInviteStatus.REVOKED, revokedAt: expect.any(Date) },
      });
    });
  });


  describe('findByToken', () => {

    it('flips status to expired when past expiresAt and still pending', async () => {

      prisma.teamInvite.findUnique.mockResolvedValue({
        id: 'i', teamId: 't1', status: TeamInviteStatus.PENDING,
        expiresAt: new Date(Date.now() - 1000),
        team: { id: 't1', name: 'X', slug: 'x', description: null },
      });

      const result = await svc.findByToken('tok');

      expect(result.status).toBe(TeamInviteStatus.EXPIRED);
    });
  });
});
