import { ConflictException, Inject, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { createPersonalTeam, PrismaClient } from '@roadboard/database';
import { hashPassword, verifyPassword, generateToken, hashToken } from '@roadboard/auth';
import { UserStatus } from '@roadboard/domain';
import { applyDemoSeed } from '@roadboard/demo-seed';
import { GraphDbClient } from '@roadboard/graph-db';
import { LoginDto } from './login.dto';
import { RegisterDto } from './register.dto';


const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000;


@Injectable()
export class AuthService {

  private readonly logger = new Logger(AuthService.name);

  constructor(@Inject('PRISMA') private readonly prisma: PrismaClient) {}


  async login(dto: LoginDto) {

    const user = await this.prisma.user.findUnique({
      where: { username: dto.username },
    });

    if (!user) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const valid = await verifyPassword(dto.password, user.password);

    if (!valid || user.status !== UserStatus.ACTIVE) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const rawToken = generateToken();
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);

    await this.prisma.session.create({
      data: {
        userId: user.id,
        token: tokenHash,
        expiresAt,
      },
    });

    return {
      token: rawToken,
      userId: user.id,
      expiresAt,
    };
  }


  async register(dto: RegisterDto) {

    const existing = await this.prisma.user.findFirst({
      where: { OR: [{ username: dto.username }, { email: dto.email }] },
    });

    if (existing) {
      // Single generic message: revealing WHICH identifier exists enables
      // username/email enumeration.
      throw new ConflictException('Username or email already in use');
    }

    const hashed = await hashPassword(dto.password);

    const seedDemoProject = dto.seedDemoProject !== false;
    const demoLocale = dto.demoLocale ?? 'it';

    const { user, teamId } = await this.prisma.$transaction(async (tx) => {

      const created = await tx.user.create({
        data: {
          username: dto.username,
          displayName: dto.displayName,
          email: dto.email,
          password: hashed,
        },
      });

      const team = await createPersonalTeam(tx, { id: created.id, username: created.username, displayName: created.displayName });

      return { user: created, teamId: team.id };
    }).catch((error: unknown) => {

      // A simultaneous request can take the username or email after the lookup above.
      if ((error as { code?: unknown } | null)?.code === 'P2002') {
        throw new ConflictException('Username or email already in use');
      }

      throw error;
    });

    if (seedDemoProject) {

      const graph = new GraphDbClient();

      try {
        await this.prisma.$transaction(async (tx) => {
          await applyDemoSeed(tx, { userId: user.id, teamId, locale: demoLocale }, graph);
        });
      } catch (err) {
        this.logger.warn(`Demo seed failed for user ${user.username}: ${(err as Error).message}`);
      } finally {
        await graph.close().catch(() => undefined);
      }
    }

    const rawToken = generateToken();
    const tokenHash = hashToken(rawToken);
    const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);

    await this.prisma.session.create({
      data: { userId: user.id, token: tokenHash, expiresAt },
    });

    return { token: rawToken, userId: user.id, expiresAt };
  }


  async logout(rawToken: string) {

    const tokenHash = hashToken(rawToken);

    const session = await this.prisma.session.findUnique({
      where: { token: tokenHash },
    });

    if (!session) {
      throw new UnauthorizedException('Invalid session token');
    }

    await this.prisma.session.update({
      where: { id: session.id },
      data: { revokedAt: new Date() },
    });

    return { success: true };
  }
}
