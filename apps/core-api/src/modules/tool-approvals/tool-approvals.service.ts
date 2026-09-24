import {
  ConflictException,
  GoneException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@roadboard/database';
import { AgentNotificationsService } from '../notifications/notifications.service';
import type {
  CreateToolApprovalDto,
  DecideToolApprovalDto,
  ToolApprovalStatus,
} from './tool-approvals.dto';


export const MAX_PENDING_APPROVALS_PER_USER = 5;

export const INPUT_SUMMARY_MAX_LENGTH = 300;

const SENSITIVE_KEY = /token|secret|password|passwd|api[_-]?key|authorization|cookie|credential/i;

// Order matters: Bearer / prefix patterns run before the key=value pattern,
// otherwise `Authorization: Bearer xyz` would mask only `Bearer` and leave `xyz`.
const VALUE_PATTERNS: Array<[RegExp, string]> = [
  [/Bearer\s+\S+/gi, 'Bearer ***'],
  [/sk-[A-Za-z0-9_-]{10,}/g, 'sk-***'],
  [/ghp_[A-Za-z0-9]{20,}/g, 'ghp_***'],
  [/github_pat_\S+/g, 'github_pat_***'],
  [/xox[bp]-\S+/g, 'xox-***'],
  [/(token|secret|password|passwd|api[_-]?key|authorization)\s*[=:]\s*\S+/gi, '$1=***'],
];

const MAX_WALK_DEPTH = 20;


export interface ToolApprovalState {
  id: string;
  status: ToolApprovalStatus;
  reason: string | null;
  decidedAt: Date | null;
  expiresAt: Date;
}


export interface ToolApprovalListItem {
  id: string;
  agentSlug: string;
  toolName: string;
  inputSummary: string;
  status: ToolApprovalStatus;
  createdAt: Date;
  expiresAt: Date;
}


const STATE_SELECT = {
  id: true,
  status: true,
  reason: true,
  decidedAt: true,
  expiresAt: true,
} as const;

const LIST_SELECT = {
  id: true,
  agentSlug: true,
  toolName: true,
  inputSummary: true,
  status: true,
  createdAt: true,
  expiresAt: true,
} as const;


function maskString(value: string): string {

  return VALUE_PATTERNS.reduce((acc, [pattern, replacement]) => acc.replace(pattern, replacement), value);
}


function maskValue(value: unknown, depth: number): unknown {

  if (typeof value === 'string') {
    return maskString(value);
  }

  if (depth >= MAX_WALK_DEPTH || value === null || typeof value !== 'object') {
    return depth >= MAX_WALK_DEPTH ? '[…]' : value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => maskValue(item, depth + 1));
  }

  const out: Record<string, unknown> = {};

  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SENSITIVE_KEY.test(key) ? '***' : maskValue(inner, depth + 1);
  }

  return out;
}


/**
 * Masked, truncated, display-only summary of a tool input.
 * Pass (a): values under sensitive keys become "***" (recursive).
 * Pass (b): secret-looking substrings in every remaining string are masked.
 * The raw input must never be logged or shown; only this summary is.
 */
export function summarizeToolInput(input: unknown): string {

  const serialized = JSON.stringify(maskValue(input, 0)) ?? '';

  if (serialized.length <= INPUT_SUMMARY_MAX_LENGTH) {
    return serialized;
  }

  return `${serialized.slice(0, INPUT_SUMMARY_MAX_LENGTH - 1)}…`;
}


@Injectable()
export class ToolApprovalsService {

  private readonly logger = new Logger(ToolApprovalsService.name);


  constructor(
    @Inject('PRISMA') private readonly prisma: PrismaClient,
    @Inject(AgentNotificationsService) private readonly notifications: AgentNotificationsService,
  ) {}


  async create(userId: string, dto: CreateToolApprovalDto): Promise<ToolApprovalState> {

    const now = new Date();
    const pending = await this.prisma.agentToolApproval.count({
      where: { userId, status: 'pending', expiresAt: { gt: now } },
    });

    if (pending >= MAX_PENDING_APPROVALS_PER_USER) {
      throw new HttpException('Too many pending approvals', HttpStatus.TOO_MANY_REQUESTS);
    }

    const agentSlug = (dto.agentSlug ?? '').trim();
    const inputSummary = summarizeToolInput(dto.toolInput);
    const row = await this.prisma.agentToolApproval.create({
      data: {
        userId,
        agentSlug,
        projectId: dto.projectId?.trim() || null,
        toolName: dto.toolName,
        toolInput: dto.toolInput as Prisma.InputJsonValue,
        inputSummary,
        status: 'pending',
        expiresAt: new Date(now.getTime() + dto.timeoutSec * 1000),
      },
      select: STATE_SELECT,
    });

    const who = agentSlug || 'An agent';

    try {
      await this.notifications.create(
        userId,
        agentSlug,
        `Approval requested: ${dto.toolName}`,
        `${who} wants to use ${dto.toolName}: ${inputSummary}`,
        'warn',
      );
    } catch (error) {
      this.logger.warn(`Tool-approval notification failed for ${row.id}: ${(error as Error).message}`);
    }

    return row as ToolApprovalState;
  }


  async getState(userId: string, id: string): Promise<ToolApprovalState> {

    const row = await this.prisma.agentToolApproval.findFirst({
      where: { id, userId },
      select: STATE_SELECT,
    });

    if (!row) {
      throw new NotFoundException('Tool approval not found');
    }

    if (row.status === 'pending' && row.expiresAt.getTime() <= Date.now()) {
      await this.expire(id);
      return { ...row, status: 'expired' } as ToolApprovalState;
    }

    return row as ToolApprovalState;
  }


  async list(userId: string, status?: ToolApprovalStatus): Promise<ToolApprovalListItem[]> {

    await this.prisma.agentToolApproval.updateMany({
      where: { userId, status: 'pending', expiresAt: { lte: new Date() } },
      data: { status: 'expired' },
    });

    const rows = await this.prisma.agentToolApproval.findMany({
      where: { userId, ...(status ? { status } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: LIST_SELECT,
    });

    return rows as ToolApprovalListItem[];
  }


  async decide(userId: string, id: string, dto: DecideToolApprovalDto): Promise<ToolApprovalState> {

    const current = await this.getState(userId, id);

    if (current.status === 'expired') {
      throw new GoneException('Tool approval expired');
    }

    if (current.status !== 'pending') {
      throw new ConflictException('Tool approval already decided');
    }

    const status: ToolApprovalStatus = dto.decision === 'approve' ? 'approved' : 'denied';
    const updated = await this.prisma.agentToolApproval.updateMany({
      where: { id, userId, status: 'pending', expiresAt: { gt: new Date() } },
      data: {
        status,
        reason: dto.reason?.trim() || null,
        decidedAt: new Date(),
        decidedByUserId: userId,
      },
    });

    if (updated.count === 0) {
      const after = await this.getState(userId, id);

      if (after.status === 'expired') {
        throw new GoneException('Tool approval expired');
      }

      throw new ConflictException('Tool approval already decided');
    }

    return this.getState(userId, id);
  }


  private async expire(id: string): Promise<void> {

    await this.prisma.agentToolApproval.updateMany({
      where: { id, status: 'pending' },
      data: { status: 'expired' },
    });
  }
}
