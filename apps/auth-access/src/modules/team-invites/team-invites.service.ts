import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaClient } from '@roadboard/database';
import {
  TeamInviteStatus,
  TeamMembershipRole,
  TeamMembershipStatus,
} from '@roadboard/domain';
import { assertTeamAdmin, assertTeamKeepsAdmin, assertTeamMember, lockTeam } from '../../common/access-checks';
import { CreateTeamInviteDto } from './create-team-invite.dto';


const DEFAULT_EXPIRES_DAYS = 7;


function generateToken(): string {

  return randomBytes(32).toString('base64url');
}


function normalizeEmail(email: string): string {

  return email.trim().toLowerCase();
}


@Injectable()
export class TeamInvitesService {

  constructor(@Inject('PRISMA') private readonly prisma: PrismaClient) {}


  async create(teamId: string, actorUserId: string, dto: CreateTeamInviteDto) {

    await assertTeamAdmin(this.prisma, teamId, actorUserId);

    const team = await this.prisma.team.findUnique({ where: { id: teamId } });

    if (!team) throw new NotFoundException(`Team ${teamId} not found`);

    const email = normalizeEmail(dto.email);
    const role = dto.role ?? TeamMembershipRole.MEMBER;

    const existingUser = await this.prisma.user.findUnique({ where: { email } });

    if (existingUser) {
      const alreadyMember = await this.prisma.teamMembership.findUnique({
        where: { teamId_userId: { teamId, userId: existingUser.id } },
      });

      if (alreadyMember && alreadyMember.status === TeamMembershipStatus.ACTIVE) {
        throw new BadRequestException(`${email} is already a member of this team`);
      }
    }

    const existingPending = await this.prisma.teamInvite.findFirst({
      where: { teamId, email, status: TeamInviteStatus.PENDING, expiresAt: { gt: new Date() } },
    });

    if (existingPending && existingPending.role !== role) {
      throw new ConflictException(
        `${email} already has a pending invite with role ${existingPending.role}. Revoke it before sending a new one.`,
      );
    }

    if (existingPending) {
      return existingPending;
    }

    const days = dto.expiresInDays ?? DEFAULT_EXPIRES_DAYS;
    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

    return this.prisma.teamInvite.create({
      data: {
        teamId,
        email,
        role,
        token: generateToken(),
        invitedByUserId: actorUserId,
        expiresAt,
      },
    });
  }


  async list(teamId: string, actorUserId: string) {

    const membership = await assertTeamMember(this.prisma, teamId, actorUserId);

    const invites = await this.prisma.teamInvite.findMany({
      where: { teamId },
      orderBy: { createdAt: 'desc' },
      include: {
        invitedBy: { select: { id: true, displayName: true, username: true } },
        acceptedBy: { select: { id: true, displayName: true, username: true } },
      },
    });

    if (membership.role === TeamMembershipRole.ADMIN) {
      return invites;
    }

    return invites.map(({ token: _token, ...invite }) => invite);
  }


  async revoke(inviteId: string, actorUserId: string) {

    const invite = await this.prisma.teamInvite.findUnique({ where: { id: inviteId } });

    if (!invite) throw new NotFoundException(`Invite ${inviteId} not found`);

    return this.prisma.$transaction(async (tx) => {

      await lockTeam(tx, invite.teamId);

      // The invite can change while this request waits for the lock.
      const current = await tx.teamInvite.findUnique({ where: { id: inviteId } });

      if (!current) throw new NotFoundException(`Invite ${inviteId} not found`);

      await assertTeamAdmin(tx, invite.teamId, actorUserId);

      if (current.status !== TeamInviteStatus.PENDING) {
        throw new BadRequestException(`Cannot revoke invite in status ${current.status}`);
      }

      return tx.teamInvite.update({
        where: { id: inviteId },
        data: { status: TeamInviteStatus.REVOKED, revokedAt: new Date() },
      });
    });
  }


  async findByToken(token: string) {

    const invite = await this.prisma.teamInvite.findUnique({
      where: { token },
      include: {
        team: { select: { id: true, name: true, slug: true, description: true } },
        invitedBy: { select: { id: true, displayName: true, username: true } },
      },
    });

    if (!invite) throw new NotFoundException('Invite not found');

    const expired = invite.expiresAt < new Date();
    const effectiveStatus = expired && invite.status === TeamInviteStatus.PENDING
      ? TeamInviteStatus.EXPIRED
      : invite.status;

    return { ...invite, status: effectiveStatus };
  }


  async accept(token: string, actorUserId: string) {

    const invite = await this.prisma.teamInvite.findUnique({ where: { token } });

    if (!invite) throw new NotFoundException('Invite not found');

    if (invite.status !== TeamInviteStatus.PENDING) {
      throw new BadRequestException(`Invite is ${invite.status}`);
    }

    if (invite.expiresAt < new Date()) {

      await this.prisma.teamInvite.update({
        where: { id: invite.id },
        data: { status: TeamInviteStatus.EXPIRED },
      });
      throw new BadRequestException('Invite has expired');
    }

    const user = await this.prisma.user.findUnique({ where: { id: actorUserId } });

    if (!user) throw new NotFoundException('User not found');

    if (normalizeEmail(user.email) !== invite.email) {
      throw new ForbiddenException(
        `This invite is for ${invite.email}. Sign in with that account to accept.`,
      );
    }

    return this.prisma.$transaction(async (tx) => {

      await lockTeam(tx, invite.teamId);

      // The invite can change while this request waits for the lock.
      const current = await tx.teamInvite.findUnique({ where: { id: invite.id } });

      if (!current) throw new NotFoundException('Invite not found');

      if (current.status !== TeamInviteStatus.PENDING) {
        throw new BadRequestException(`Invite is ${current.status}`);
      }

      if (current.expiresAt < new Date()) {
        throw new BadRequestException('Invite has expired');
      }

      const existing = await tx.teamMembership.findUnique({
        where: { teamId_userId: { teamId: invite.teamId, userId: user.id } },
      });

      if (existing) {

        await assertTeamKeepsAdmin(tx, existing, { role: invite.role, status: TeamMembershipStatus.ACTIVE });

        await tx.teamMembership.update({
          where: { id: existing.id },
          data: { status: TeamMembershipStatus.ACTIVE, role: invite.role },
        });
      } else {

        await tx.teamMembership.create({
          data: {
            teamId: invite.teamId,
            userId: user.id,
            role: invite.role,
            status: TeamMembershipStatus.ACTIVE,
          },
        });
      }

      return tx.teamInvite.update({
        where: { id: invite.id },
        data: {
          status: TeamInviteStatus.ACCEPTED,
          acceptedAt: new Date(),
          acceptedByUserId: user.id,
        },
      });
    });
  }
}
