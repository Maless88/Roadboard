import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaClient } from '@roadboard/database';
import { hashToken } from '@roadboard/auth';
import { UserStatus } from '@roadboard/domain';


const PUBLIC_FIELDS = {
  id: true,
  userId: true,
  expiresAt: true,
  createdAt: true,
  revokedAt: true,
} as const;


@Injectable()
export class SessionsService {

  constructor(@Inject('PRISMA') private readonly prisma: PrismaClient) {}


  async validate(rawToken: string) {

    const tokenHash = hashToken(rawToken);

    const session = await this.prisma.session.findUnique({
      where: { token: tokenHash },
      include: { user: true },
    });

    if (!session) {
      throw new UnauthorizedException('Invalid session token');
    }

    if (session.revokedAt) {
      throw new UnauthorizedException('Session has been revoked');
    }

    if (session.expiresAt < new Date()) {
      throw new UnauthorizedException('Session has expired');
    }

    if (session.user.status !== UserStatus.ACTIVE) {
      throw new UnauthorizedException('User account disabled');
    }

    return {
      sessionId: session.id,
      userId: session.userId,
      username: session.user.username,
      displayName: session.user.displayName,
      email: session.user.email,
      role: session.user.role,
      managerId: session.user.managerId,
      expiresAt: session.expiresAt,
    };
  }


  async findByUser(userId: string, callerId: string) {

    if (userId !== callerId) {
      throw new ForbiddenException('You can only list your own sessions');
    }

    return this.prisma.session.findMany({
      where: { userId },
      select: PUBLIC_FIELDS,
      orderBy: { createdAt: 'desc' },
    });
  }


  async revoke(id: string, callerId: string) {

    const session = await this.prisma.session.findUnique({
      where: { id },
    });

    if (!session) {
      throw new NotFoundException(`Session ${id} not found`);
    }

    if (session.userId !== callerId) {
      throw new ForbiddenException('You can only revoke your own sessions');
    }

    return this.prisma.session.update({
      where: { id },
      data: { revokedAt: new Date() },
      select: PUBLIC_FIELDS,
    });
  }
}
