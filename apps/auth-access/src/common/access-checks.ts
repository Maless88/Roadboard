import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { Prisma, TeamMembership } from '@roadboard/database';
import { TeamMembershipRole, TeamMembershipStatus, UserStatus } from '@roadboard/domain';


async function findActiveMembership(db: Prisma.TransactionClient, teamId: string, userId: string) {

  const membership = await db.teamMembership.findUnique({
    where: { teamId_userId: { teamId, userId } },
  });

  return membership?.status === TeamMembershipStatus.ACTIVE ? membership : null;
}


export async function assertTeamMember(
  db: Prisma.TransactionClient,
  teamId: string,
  userId: string,
): Promise<TeamMembership> {

  const membership = await findActiveMembership(db, teamId, userId);

  if (!membership) {
    throw new ForbiddenException('Team membership required');
  }

  return membership;
}


export async function assertTeamAdmin(db: Prisma.TransactionClient, teamId: string, userId: string): Promise<void> {

  const membership = await findActiveMembership(db, teamId, userId);

  if (membership?.role !== TeamMembershipRole.ADMIN) {
    throw new ForbiddenException('Team admin role required');
  }
}


export async function lockTeam(tx: Prisma.TransactionClient, teamId: string): Promise<void> {

  await tx.$queryRaw`SELECT id FROM teams WHERE id = ${teamId} FOR UPDATE`;
}


/** Refuses a change (`next`) or a removal (no `next`) that leaves the team without an active admin. Call after `lockTeam`. */
export async function assertTeamKeepsAdmin(
  tx: Prisma.TransactionClient,
  membership: TeamMembership,
  next?: { role?: string; status?: string },
): Promise<void> {

  const isActiveAdmin = ({ role, status }: { role: string; status: string }) =>
    role === TeamMembershipRole.ADMIN && status === TeamMembershipStatus.ACTIVE;

  const staysAdmin = next !== undefined
    && isActiveAdmin({ role: next.role ?? membership.role, status: next.status ?? membership.status });

  if (!isActiveAdmin(membership) || staysAdmin) {
    return;
  }

  const otherAdmins = await tx.teamMembership.count({
    where: {
      teamId: membership.teamId,
      id: { not: membership.id },
      role: TeamMembershipRole.ADMIN,
      status: TeamMembershipStatus.ACTIVE,
      user: { status: UserStatus.ACTIVE },
    },
  });

  if (otherAdmins === 0) {
    throw new ConflictException('The team must keep at least one active admin');
  }
}
