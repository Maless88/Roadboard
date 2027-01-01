import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConflictException } from '@nestjs/common';
import { backfillPersonalTeam } from '@roadboard/database';
import { applyDemoSeed } from '@roadboard/demo-seed';
import { AuthService } from '../auth/auth.service';
import { UsersService } from './users.service';


vi.mock('@roadboard/demo-seed', () => ({ applyDemoSeed: vi.fn() }));


interface TeamRow { id: string; name: string; slug: string; description: string | null }
interface MembershipRow { id: string; teamId: string; userId: string; role: string; status: string }
interface UserRow { id: string; username: string; displayName: string }
interface MembershipQuery { orderBy?: { id: 'asc' }; take?: number }


function makeDb() {

  const teams: TeamRow[] = [];
  const memberships: MembershipRow[] = [];
  let sequence = 0;

  const nextId = (prefix: string) => `${prefix}${String(++sequence).padStart(10, '0')}`;

  // Stored newest first, so that a query without orderBy does not look ordered.
  const query = (rows: MembershipRow[], { orderBy, take }: MembershipQuery) =>
    (orderBy ? [...rows].sort((a, b) => a.id.localeCompare(b.id)) : rows).slice(0, take);

  const team = {
    createManyAndReturn: vi.fn(async ({ data, skipDuplicates }: { data: Omit<TeamRow, 'id'>[]; skipDuplicates?: boolean }) =>
      data.flatMap((row) => {

        if (teams.some((t) => t.slug === row.slug || t.name === row.name)) {

          if (skipDuplicates) {
            return [];
          }

          throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
        }

        const created = { id: nextId('t'), ...row };
        teams.push(created);

        return [created];
      })),
  };

  const teamMembership = {
    findMany: vi.fn(async (args: MembershipQuery & {
      where: { userId: string };
      include: { team: { include: { memberships: MembershipQuery } } };
    }) => query(memberships.filter((m) => m.userId === args.where.userId), args).map((m) => ({
      ...m,
      team: {
        ...teams.find((t) => t.id === m.teamId),
        memberships: query(memberships.filter((x) => x.teamId === m.teamId), args.include.team.include.memberships),
      },
    }))),
    create: vi.fn(async ({ data }: { data: Omit<MembershipRow, 'id'> }) => {

      const created = { id: nextId('m'), ...data };
      memberships.unshift(created);

      return created;
    }),
  };

  const user = {
    findFirst: vi.fn(async () => null),
    create: vi.fn(async ({ data }: { data: Omit<UserRow, 'id'> }) => ({ id: 'user-00000009', ...data })),
  };

  const $queryRaw = vi.fn(async (_sql: TemplateStringsArray, ..._values: unknown[]) => []);

  const tx = { team, teamMembership, user, $queryRaw };
  const prisma = {
    ...tx,
    session: { create: vi.fn() },
    $transaction: vi.fn(async (cb: (client: typeof tx) => unknown) => cb(tx)),
  };

  return {
    teams,
    memberships,
    prisma,
    backfill: (u: UserRow) => backfillPersonalTeam(tx as never, u),
    addTeam: (slug: string, name: string, description: string | null = null) => {

      const row = { id: nextId('t'), slug, name, description };
      teams.push(row);

      return row;
    },
    addMember: (teamId: string, userId: string, role: string) =>
      teamMembership.create({ data: { teamId, userId, role, status: 'active' } }),
  };
}


const mario: UserRow = { id: 'user-00000001', username: 'mario.rossi', displayName: 'Mario' };
const other: UserRow = { id: 'user-00000002', username: 'Mario_Rossi', displayName: 'Other' };


describe('backfillPersonalTeam', () => {

  let db: ReturnType<typeof makeDb>;


  beforeEach(() => {

    db = makeDb();
  });


  async function expectOwnTeam(user: UserRow, slug: string, name: string) {

    const existingTeams = [...db.teams];
    const existingMemberships = [...db.memberships];

    expect(await db.backfill(user)).toMatchObject({ status: 'created' });

    const team = db.teams.at(-1)!;

    expect(team).toMatchObject({ slug, name, description: `Personal workspace for ${user.displayName}` });
    expect(db.teams).toHaveLength(existingTeams.length + 1);

    const added = db.memberships.filter((m) => !existingMemberships.includes(m));

    expect(added).toEqual([expect.objectContaining({ teamId: team.id, userId: user.id, role: 'admin', status: 'active' })]);
  }


  async function expectUnchanged(user: UserRow, status: 'present' | 'unclear') {

    const before = structuredClone([db.teams, db.memberships]);
    db.prisma.team.createManyAndReturn.mockClear();
    db.prisma.teamMembership.create.mockClear();

    expect(await db.backfill(user)).toEqual({ status });
    expect([db.teams, db.memberships]).toEqual(before);
    expect(db.prisma.team.createManyAndReturn).not.toHaveBeenCalled();
    expect(db.prisma.teamMembership.create).not.toHaveBeenCalled();
  }


  it('uses the slug from the username when it is free', async () => {

    await expectOwnTeam(mario, 'mario-rossi', 'Mario (personal)');
  });


  it('falls back to the user id when the username gives an empty slug', async () => {

    await expectOwnTeam({ ...mario, username: '___' }, mario.id, 'Mario (personal)');
  });


  it('creates a new team when a shared team has the slug', async () => {

    db.addTeam('mario-rossi', 'Shared');

    await expectOwnTeam(mario, 'mario-rossi-00000001', 'Mario (personal 00000001)');
  });


  it.each(['mario.rossi', 'Mario.Rossi', 'mario_rossi', 'mario-rossi'])(
    'creates a new team when the personal team of %s has the slug', async (username) => {

      await db.backfill({ ...other, username });

      await expectOwnTeam(mario, 'mario-rossi-00000001', 'Mario (personal 00000001)');
    });


  it('keeps the slug from the username when only the name is taken', async () => {

    db.addTeam('something-else', 'Mario (personal)');

    await expectOwnTeam(mario, 'mario-rossi', 'Mario (personal 00000001)');
  });


  it('throws when no candidate can be inserted', async () => {

    db.addTeam('mario-rossi', 'Shared');
    db.addTeam('mario-rossi-00000001', 'Shared too');

    await expect(db.backfill(mario)).rejects.toThrow('Could not create a personal team');
    expect(db.memberships).toHaveLength(0);
  });


  it('creates a team for a plain member of a shared team with the slug', async () => {

    const shared = db.addTeam('mario-rossi', 'Shared');
    await db.addMember(shared.id, mario.id, 'member');

    await expectOwnTeam(mario, 'mario-rossi-00000001', 'Mario (personal 00000001)');
  });


  it('creates a team for a plain member of the personal team of another user', async () => {

    await db.backfill(other);
    await db.addMember(db.teams[0]!.id, mario.id, 'member');

    await expectOwnTeam(mario, 'mario-rossi-00000001', 'Mario (personal 00000001)');
  });


  it('finds the team on a second run', async () => {

    await db.backfill(mario);

    await expectUnchanged(mario, 'present');
  });


  it('finds the suffixed team on a second run, also with an edited description', async () => {

    db.addTeam('mario-rossi', 'Shared');
    await db.backfill(mario);
    await expectUnchanged(mario, 'present');

    db.teams[1]!.description = 'Edited';

    await expectUnchanged(mario, 'present');
  });


  it('finds the team of an owner whose username changed', async () => {

    await db.backfill(mario);

    await expectUnchanged({ ...mario, username: 'renamed' }, 'present');
  });


  it('finds the team of an owner who added another admin', async () => {

    await db.backfill(mario);
    await db.addMember(db.teams[0]!.id, other.id, 'admin');

    await expectUnchanged(mario, 'present');
  });


  it('leaves an owner who edited the description', async () => {

    await db.backfill(mario);
    db.teams[0]!.description = 'Edited';

    await expectUnchanged(mario, 'unclear');
  });


  it('leaves an owner whose display name changed', async () => {

    await db.backfill(mario);

    await expectUnchanged({ ...mario, displayName: 'Mari' }, 'unclear');
  });


  it('leaves an admin of a shared team', async () => {

    const shared = db.addTeam('mario-rossi', 'Shared');
    await db.addMember(shared.id, mario.id, 'admin');

    await expectUnchanged(mario, 'unclear');
  });


  it('leaves a later admin of the personal team of another user, also when the owner is gone', async () => {

    await db.backfill(other);
    await db.addMember(db.teams[0]!.id, mario.id, 'admin');
    await expectUnchanged(mario, 'unclear');

    db.memberships.pop();
    expect(db.memberships).toEqual([expect.objectContaining({ userId: mario.id })]);

    await expectUnchanged(mario, 'unclear');
  });


  it('leaves a later admin with the same display name as the owner', async () => {

    await db.backfill({ ...other, displayName: mario.displayName });
    await db.addMember(db.teams[0]!.id, mario.id, 'admin');

    await expectUnchanged(mario, 'unclear');
  });


  it('leaves a plain member of the suffixed team', async () => {

    const team = db.addTeam('mario-rossi-00000001', 'Suffixed');
    await db.addMember(team.id, mario.id, 'member');

    await expectUnchanged(mario, 'unclear');
  });


  it('leaves the earliest member of the matching team who is admin only of another team', async () => {

    await db.backfill(mario);
    db.memberships[0]!.role = 'member';
    const shared = db.addTeam('shared', 'Shared');
    await db.addMember(shared.id, mario.id, 'admin');

    await expectUnchanged(mario, 'unclear');
  });


  it('locks the user row before reading the memberships', async () => {

    await db.backfill(mario);

    const { $queryRaw, teamMembership } = db.prisma;
    const [sql, ...values] = $queryRaw.mock.calls[0]!;

    expect(sql.join('?')).toContain('FOR UPDATE');
    expect(values).toEqual([mario.id]);
    expect($queryRaw.mock.invocationCallOrder[0]).toBeLessThan(teamMembership.findMany.mock.invocationCallOrder[0]!);
  });
});


describe('user creation', () => {

  const dto = { username: 'mario.rossi', displayName: 'Mario', email: 'mario@example.com', password: 'password-123' };

  let db: ReturnType<typeof makeDb>;


  beforeEach(() => {

    vi.mocked(applyDemoSeed).mockReset();
    db = makeDb();
  });


  it('UsersService.create() gives the user a new team when the slug is taken', async () => {

    const shared = db.addTeam('mario-rossi', 'Shared');

    const user = await new UsersService(db.prisma as never).create(dto);

    const team = db.teams.find((t) => t.slug === 'mario-rossi-00000009');
    expect(team).toBeDefined();
    expect(team?.id).not.toBe(shared.id);
    expect(db.memberships).toEqual([expect.objectContaining({ teamId: team?.id, userId: user.id, role: 'admin' })]);
  });


  it('register() uses the new team for the demo project when the slug is taken', async () => {

    db.addTeam('mario-rossi', 'Shared');

    const { userId } = await new AuthService(db.prisma as never).register(dto);

    const team = db.teams.find((t) => t.slug === 'mario-rossi-00000009');
    expect(team).toBeDefined();
    expect(db.memberships).toEqual([expect.objectContaining({ teamId: team?.id, userId, role: 'admin' })]);
    expect(applyDemoSeed).toHaveBeenCalledWith(
      expect.anything(), expect.objectContaining({ userId, teamId: team?.id }), expect.anything());
  });


  it('register() answers with a conflict when the transaction fails with P2002', async () => {

    db.prisma.$transaction.mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }));

    const error: unknown = await new AuthService(db.prisma as never).register(dto).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).message).toBe('Username or email already in use');
  });


  it('register() rethrows other transaction errors', async () => {

    const failure = Object.assign(new Error('other'), { code: 'P2003' });
    db.prisma.$transaction.mockRejectedValueOnce(failure);

    await expect(new AuthService(db.prisma as never).register(dto)).rejects.toBe(failure);
  });
});
