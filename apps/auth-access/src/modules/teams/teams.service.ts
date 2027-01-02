import { ConflictException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { PrismaClient } from '@roadboard/database';
import { GrantSubjectType, TeamMembershipRole, TeamMembershipStatus } from '@roadboard/domain';
import { assertTeamAdmin, lockTeam } from '../../common/access-checks';
import { CreateTeamDto } from './create-team.dto';
import { UpdateTeamDto } from './update-team.dto';


@Injectable()
export class TeamsService {

  constructor(@Inject('PRISMA') private readonly prisma: PrismaClient) {}


  async create(dto: CreateTeamDto, callerId: string) {

    return this.prisma.team.create({
      data: {
        name: dto.name,
        slug: dto.slug,
        description: dto.description,
        memberships: {
          create: { userId: callerId, role: TeamMembershipRole.ADMIN, status: TeamMembershipStatus.ACTIVE },
        },
      },
    });
  }


  async findAll(callerId: string) {

    return this.prisma.team.findMany({
      where: { memberships: { some: { userId: callerId, status: TeamMembershipStatus.ACTIVE } } },
    });
  }


  async findOne(idOrSlug: string, callerId: string) {

    const isCuid = /^c[a-z0-9]{24}$/.test(idOrSlug);

    const membership = await this.prisma.teamMembership.findFirst({
      where: {
        userId: callerId,
        status: TeamMembershipStatus.ACTIVE,
        team: isCuid ? { id: idOrSlug } : { slug: idOrSlug },
      },
      include: { team: true },
    });

    if (!membership) {
      throw new ForbiddenException('Team membership required');
    }

    return membership.team;
  }


  async update(idOrSlug: string, dto: UpdateTeamDto, callerId: string) {

    const existing = await this.findOne(idOrSlug, callerId);

    await assertTeamAdmin(this.prisma, existing.id, callerId);

    return this.prisma.team.update({
      where: { id: existing.id },
      data: dto,
    });
  }


  async delete(idOrSlug: string, callerId: string) {

    const { id } = await this.findOne(idOrSlug, callerId);

    return this.prisma.$transaction(async (tx) => {

      await lockTeam(tx, id);
      await assertTeamAdmin(tx, id, callerId);

      const projects = await tx.project.count({ where: { ownerTeamId: id } });
      const agentConfigs = await tx.agentConfig.count({ where: { ownerTeamId: id } });

      if (projects > 0 || agentConfigs > 0) {
        throw new ConflictException('The team still owns projects or agent configs');
      }

      await tx.projectGrant.deleteMany({ where: { subjectType: GrantSubjectType.TEAM, subjectId: id } });
      await tx.teamMembership.deleteMany({ where: { teamId: id } });

      return tx.team.delete({ where: { id } });
    });
  }
}
