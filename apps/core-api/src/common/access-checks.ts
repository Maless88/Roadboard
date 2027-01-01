import { ForbiddenException, Logger } from '@nestjs/common';
import type { PrismaClient } from '@roadboard/database';
import { type GrantType, TeamMembershipStatus } from '@roadboard/domain';
import { optionalEnv } from '@roadboard/config';


interface GrantCheckResponse {
  allowed: boolean;
}


const logger = new Logger('GrantCheckGuard');


export async function assertActiveMember(prisma: PrismaClient, teamId: string, userId: string): Promise<void> {

  const membership = await prisma.teamMembership.findFirst({
    where: { teamId, userId, status: TeamMembershipStatus.ACTIVE },
    select: { id: true },
  });

  if (!membership) {
    throw new ForbiddenException('Not an active member of the target team');
  }
}


export async function assertProjectGrant(
  userId: string,
  projectId: string,
  requiredGrant: GrantType,
  authorization: string | undefined,
): Promise<void> {

  try {

    const host = optionalEnv('AUTH_ACCESS_HOST', 'localhost');
    const port = optionalEnv('AUTH_ACCESS_PORT', '4002');
    const url = new URL(`http://${host}:${port}/grants/check`);
    url.searchParams.set('projectId', projectId);
    url.searchParams.set('subjectType', 'user');
    url.searchParams.set('subjectId', userId);
    url.searchParams.set('grantType', requiredGrant);

    const response = await fetch(url.toString(), { headers: authorization ? { authorization } : {} });

    if (!response.ok) {
      throw new ForbiddenException('Grant check failed');
    }

    const data = (await response.json()) as GrantCheckResponse;

    if (data.allowed !== true) {
      logger.warn('Grant check failed', { requiredGrant, projectId, subjectId: userId });
      throw new ForbiddenException({
        message: 'Insufficient permissions',
        requiredGrant,
        projectId,
      });
    }
  } catch (error) {

    if (error instanceof ForbiddenException) {
      throw error;
    }

    throw new ForbiddenException('Grant check service unavailable');
  }
}
