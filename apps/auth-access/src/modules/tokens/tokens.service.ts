import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaClient } from '@roadboard/database';
import { McpTokenStatus } from '@roadboard/domain';
import { generateToken, hashToken } from '@roadboard/auth';
import { CreateTokenDto } from './create-token.dto';


const PUBLIC_FIELDS = {
  id: true,
  name: true,
  scopes: true,
  status: true,
  expiresAt: true,
  createdAt: true,
  revokedAt: true,
} as const;


@Injectable()
export class TokensService {

  constructor(@Inject('PRISMA') private readonly prisma: PrismaClient) {}


  async create(dto: CreateTokenDto, callerId: string) {

    if (dto.userId !== callerId) {
      throw new ForbiddenException('You can only create your own tokens');
    }

    const rawToken = generateToken();
    const tokenHash = hashToken(rawToken);

    const mcpToken = await this.prisma.mcpToken.create({
      data: {
        userId: dto.userId,
        name: dto.name,
        tokenHash,
        scopes: dto.scopes,
        status: McpTokenStatus.ACTIVE,
        expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
      },
    });

    return {
      id: mcpToken.id,
      token: rawToken,
      name: mcpToken.name,
      scopes: mcpToken.scopes,
      expiresAt: mcpToken.expiresAt,
      createdAt: mcpToken.createdAt,
    };
  }


  async findByUser(userId: string, callerId: string) {

    if (userId !== callerId) {
      throw new ForbiddenException('You can only list your own tokens');
    }

    return this.prisma.mcpToken.findMany({
      where: { userId },
      select: PUBLIC_FIELDS,
      orderBy: { createdAt: 'desc' },
    });
  }


  async validate(rawToken: string) {

    const tokenHash = hashToken(rawToken);

    const mcpToken = await this.prisma.mcpToken.findUnique({
      where: { tokenHash },
      include: { user: { select: { status: true } } },
    });

    if (!mcpToken) {
      throw new UnauthorizedException('Invalid token');
    }

    if (mcpToken.status === McpTokenStatus.REVOKED || mcpToken.revokedAt) {
      throw new UnauthorizedException('Token has been revoked');
    }

    if (mcpToken.expiresAt && mcpToken.expiresAt < new Date()) {
      throw new UnauthorizedException('Token has expired');
    }

    if (!mcpToken.user || mcpToken.user.status !== 'active') {
      throw new UnauthorizedException('User account disabled');
    }

    return {
      userId: mcpToken.userId,
      scopes: mcpToken.scopes,
      tokenId: mcpToken.id,
      tokenName: mcpToken.name,
    };
  }


  async revoke(id: string, callerId: string) {

    const mcpToken = await this.prisma.mcpToken.findUnique({
      where: { id },
    });

    if (!mcpToken) {
      throw new NotFoundException(`Token ${id} not found`);
    }

    if (mcpToken.userId !== callerId) {
      throw new ForbiddenException('You can only revoke your own tokens');
    }

    return this.prisma.mcpToken.update({
      where: { id },
      data: {
        status: McpTokenStatus.REVOKED,
        revokedAt: new Date(),
      },
      select: PUBLIC_FIELDS,
    });
  }
}
