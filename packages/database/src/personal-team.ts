import type { Prisma } from '@prisma/client';


interface PersonalTeamUser { id: string; username: string; displayName: string }


function personalTeamFields(user: PersonalTeamUser) {

  const slug = user.username.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || user.id;
  const suffix = user.id.slice(-8);

  return { slug, suffix, ownSlug: `${slug}-${suffix}`, description: `Personal workspace for ${user.displayName}` };
}


export async function createPersonalTeam(tx: Prisma.TransactionClient, user: PersonalTeamUser) {

  const { slug, suffix, ownSlug, description } = personalTeamFields(user);

  const candidates = [
    { slug, name: `${user.displayName} (personal)` },
    { slug, name: `${user.displayName} (personal ${suffix})` },
    { slug: ownSlug, name: `${user.displayName} (personal ${suffix})` },
  ];

  for (const candidate of candidates) {

    // skipDuplicates instead of catching P2002: in Postgres that error aborts the surrounding transaction.
    const [team] = await tx.team.createManyAndReturn({
      data: [{ ...candidate, description }],
      skipDuplicates: true,
    });

    if (team) {
      await tx.teamMembership.create({
        data: { teamId: team.id, userId: user.id, role: 'admin', status: 'active' },
      });

      return team;
    }
  }

  throw new Error(`Could not create a personal team for user ${user.id}`);
}


export async function backfillPersonalTeam(tx: Prisma.TransactionClient, user: PersonalTeamUser) {

  // A simultaneous run waits here, so its membership read sees the team created by the first one.
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${user.id} FOR UPDATE`;

  const { ownSlug, description } = personalTeamFields(user);

  const memberships = await tx.teamMembership.findMany({
    where: { userId: user.id },
    // No createdAt here: the lowest id approximates the earliest membership, it does not prove who created the team.
    include: { team: { include: { memberships: { orderBy: { id: 'asc' }, take: 1 } } } },
  });

  const present = memberships.some(({ id, role, team }) =>
    role === 'admin'
    && (team.slug === ownSlug || (team.memberships[0]?.id === id && team.description === description)));

  if (present) {
    return { status: 'present' as const };
  }

  if (memberships.some(({ role, team }) => role === 'admin' || team.slug === ownSlug)) {
    return { status: 'unclear' as const };
  }

  return { status: 'created' as const, team: await createPersonalTeam(tx, user) };
}
