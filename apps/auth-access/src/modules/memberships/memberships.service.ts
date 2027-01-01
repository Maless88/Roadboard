import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaClient, type Prisma } from '@roadboard/database';
import { TeamMembershipRole, TeamMembershipStatus } from '@roadboard/domain';
import { assertTeamAdmin, assertTeamKeepsAdmin, assertTeamMember, lockTeam } from '../../common/access-checks';
import type { RequestUser } from '../../common/user.decorator';
import { CreateMembershipDto } from './create-membership.dto';
import { UpdateMembershipDto } from './update-membership.dto';


@Injectable()
export class MembershipsService {

  constructor(@Inject('PRISMA') private readonly prisma: PrismaClient) {}


  async create(dto: CreateMembershipDto, callerId: string) {

    await assertTeamAdmin(this.prisma, dto.teamId, callerId);

    return this.prisma.teamMembership.create({
      data: {
        teamId: dto.teamId,
        userId: dto.userId,
        role: dto.role ?? TeamMembershipRole.MEMBER,
        status: TeamMembershipStatus.ACTIVE,
      },
    });
  }


  async findByTeam(teamId: string, caller: RequestUser) {

    if (!caller.sessionId) {
      throw new ForbiddenException('A session is required to list team memberships');
    }

    await assertTeamMember(this.prisma, teamId, caller.userId);

    return this.prisma.teamMembership.findMany({
      where: { teamId },
      include: {
        user: {
          select: {
            id: true,
            username: true,
            displayName: true,
            email: true,
            status: true,
            createdAt: true,
            updatedAt: true,
          },
        },
      },
    });
  }


  async findByUser(userId: string, callerId: string) {

    if (userId !== callerId) {
      throw new ForbiddenException('You can only list your own memberships');
    }

    return this.prisma.teamMembership.findMany({
      where: { userId },
      include: {
        team: true,
      },
    });
  }


  async findOne(id: string, db: Prisma.TransactionClient = this.prisma) {

    const membership = await db.teamMembership.findUnique({
      where: { id },
    });

    if (!membership) {
      throw new NotFoundException(`Membership ${id} not found`);
    }

    return membership;
  }


  async update(id: string, dto: UpdateMembershipDto, callerId: string) {

    const { teamId } = await this.findOne(id);

    return this.prisma.$transaction(async (tx) => {

      await lockTeam(tx, teamId);

      const target = await this.findOne(id, tx);

      await assertTeamAdmin(tx, teamId, callerId);
      await assertTeamKeepsAdmin(tx, target, dto);

      return tx.teamMembership.update({
        where: { id },
        data: dto,
      });
    });
  }


  async delete(id: string, callerId: string) {

    const { teamId } = await this.findOne(id);

    return this.prisma.$transaction(async (tx) => {

      await lockTeam(tx, teamId);

      const target = await this.findOne(id, tx);

      if (target.userId !== callerId) {
        await assertTeamAdmin(tx, teamId, callerId);
      }

      await assertTeamKeepsAdmin(tx, target);

      return tx.teamMembership.delete({ where: { id } });
    });
  }
}
