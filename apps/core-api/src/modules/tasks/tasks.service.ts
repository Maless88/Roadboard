import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@roadboard/database';
import { TaskStatus } from '@roadboard/domain';
import type { AuthUser } from '../../common/auth-user';
import { AuditService } from '../audit/audit.service';
import { CreateTaskDto } from './create-task.dto';
import { UpdateTaskDto } from './update-task.dto';
import { TASK_COMPACT_FIELDS, type TaskField } from '../../common/query.dto';


interface FindAllFilters {
  projectId: string;
  phaseId?: string;
  status?: TaskStatus;
  statuses?: TaskStatus[];
  updatedSince?: string;
  take?: number;
  limit?: number;
  cursor?: string;
  compact?: boolean;
  fields?: TaskField[];
}


interface CountFilters {
  projectId: string;
  phaseId?: string;
  status?: TaskStatus;
  statuses?: TaskStatus[];
}


export interface PaginatedTasks<T> {
  items: T[];
  nextCursor: string | null;
}


const USER_SELECT = { select: { id: true, username: true, displayName: true } } as const;


const RESERVATION_RELATIONS = {
  reservedByUser: USER_SELECT,
  reservedByToken: { select: { name: true } },
} as const;


const TASK_INCLUDE = {
  createdBy: USER_SELECT,
  updatedBy: USER_SELECT,
  ...RESERVATION_RELATIONS,
} as const;


const RESERVATION_MS = 24 * 60 * 60 * 1000;


const NO_RESERVATION = {
  reservedAt: null,
  reservedUntil: null,
  reservedByLabel: null,
  reservedByUserId: null,
  reservedByTokenId: null,
} as const;


type ReservableTask = Prisma.TaskGetPayload<{ include: typeof RESERVATION_RELATIONS }>;


type ReservationColumns = Pick<ReservableTask, keyof typeof NO_RESERVATION | keyof typeof RESERVATION_RELATIONS>;


// The only way a task leaves this service: replaces the raw columns with the public `reservation`.
function withReservation<T extends object>(row: T & Partial<ReservationColumns>, now = new Date()) {

  const {
    reservedAt,
    reservedUntil,
    reservedByLabel,
    reservedByUserId,
    reservedByTokenId,
    reservedByUser,
    reservedByToken,
    ...task
  } = row;

  const reservation = reservedUntil && reservedUntil > now
    ? {
        agentLabel: reservedByLabel,
        tokenName: reservedByToken?.name ?? null,
        user: reservedByUser ?? null,
        since: reservedAt,
        until: reservedUntil,
      }
    : null;

  return { ...task, reservation };
}


// The `since` the caller has seen: null when it saw the task free, undefined when it does not say.
type SeenSince = Date | null | undefined;


type Reservation = NonNullable<ReturnType<typeof withReservation>['reservation']>;


function taskReserved(id: string, reservation: Reservation): ConflictException {

  const { agentLabel, tokenName, until } = reservation;

  return new ConflictException({
    error: 'TASK_RESERVED',
    message: `Task ${id} is reserved by ${agentLabel} (token ${tokenName ?? 'deleted'}) until ${until.toISOString()}.`,
    details: reservation,
  });
}


function isHolder(task: ReservableTask, tokenId: string, agentLabel: string): boolean {

  return task.reservedByTokenId === tokenId && task.reservedByLabel === agentLabel;
}


function isClosed(status?: string): boolean {

  return status === TaskStatus.DONE || status === TaskStatus.CANCELLED;
}


function requireMcpToken(user: AuthUser): string {

  if (user.source !== 'mcp' || !user.mcpTokenId) {
    throw new ForbiddenException('This action requires an MCP token');
  }

  return user.mcpTokenId;
}


@Injectable()
export class TasksService {

  constructor(
    @Inject('PRISMA') private readonly prisma: PrismaClient,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}


  async create(dto: CreateTaskDto, user: AuthUser) {

    const existing = dto.id
      ? await this.prisma.task.findUnique({ where: { id: dto.id } })
      : null;

    if (existing && existing.projectId !== dto.projectId) {
      throw new ConflictException(
        `Task ${dto.id} already exists in a different project`,
      );
    }

    const task = existing
      ? await this.prisma.$transaction(async (tx) => {
          await this.lockForWrite(tx, existing.id, dto.projectId, undefined, user);

          return tx.task.update({
            where: { id: existing.id },
            data: {
              phaseId: dto.phaseId,
              title: dto.title,
              description: dto.description,
              status: dto.status,
              priority: dto.priority,
              assigneeId: dto.assigneeId,
              dueDate: dto.dueDate,
              updatedByUserId: user.userId,
              ...(isClosed(dto.status) ? NO_RESERVATION : {}),
            },
            include: TASK_INCLUDE,
          });
        })
      : await this.prisma.task.create({
          data: {
            id: dto.id,
            projectId: dto.projectId,
            phaseId: dto.phaseId,
            title: dto.title,
            description: dto.description,
            status: dto.status,
            priority: dto.priority,
            assigneeId: dto.assigneeId,
            dueDate: dto.dueDate,
            createdByUserId: user.userId,
            updatedByUserId: user.userId,
          },
          include: TASK_INCLUDE,
        });

    await this.audit.recordForUser(
      user,
      existing ? 'task.updated' : 'task.created',
      'task',
      task.id,
      task.projectId,
      { title: task.title, phaseId: task.phaseId },
    );

    await this.recomputePhaseStatus(task.phaseId);
    await this.recomputeProjectStatus(task.projectId);

    return withReservation(task);
  }


  async findAll(filters: FindAllFilters) {

    this.validateStatusFilters(filters);

    const where: Record<string, unknown> = { projectId: filters.projectId };

    if (filters.phaseId) {
      where.phaseId = filters.phaseId;
    }

    if (filters.status) {
      where.status = filters.status;
    } else if (filters.statuses && filters.statuses.length > 0) {
      where.status = { in: filters.statuses };
    }

    if (filters.updatedSince) {
      where.updatedAt = { gt: new Date(filters.updatedSince) };
    }

    const orderBy = filters.updatedSince
      ? [{ updatedAt: 'asc' as const }, { id: 'asc' as const }]
      : [{ createdAt: 'desc' as const }, { id: 'desc' as const }];
    const explicit = filters.fields && filters.fields.length > 0 ? filters.fields : null;
    const useSelect = filters.compact === true || explicit !== null;
    const isPaginated = filters.limit !== undefined;

    const baseArgs: Record<string, unknown> = { where, orderBy };

    if (useSelect) {
      const chosen = explicit ?? TASK_COMPACT_FIELDS;
      const select: Record<string, unknown> = {
        id: true,
        reservedAt: true,
        reservedUntil: true,
        reservedByLabel: true,
        ...RESERVATION_RELATIONS,
      };

      for (const f of chosen) {
        select[f] = true;
      }
      baseArgs.select = select;
    } else {
      baseArgs.include = TASK_INCLUDE;
    }

    if (isPaginated) {
      const limit = filters.limit!;
      const args = {
        ...baseArgs,
        take: limit + 1,
        ...(filters.cursor ? { cursor: { id: filters.cursor }, skip: 1 } : {}),
      };

      const items = (await this.prisma.task.findMany(args as never)) as Array<{ id: string }>;
      const hasMore = items.length > limit;
      const page = (hasMore ? items.slice(0, limit) : items).map((item) => withReservation(item));
      const nextCursor = hasMore ? page[page.length - 1].id : null;
      return { items: page, nextCursor } satisfies PaginatedTasks<unknown>;
    }

    if (filters.take) {
      baseArgs.take = filters.take;
    }

    const tasks = await this.prisma.task.findMany(baseArgs as never);

    return tasks.map((task) => withReservation(task));
  }


  async count(filters: CountFilters): Promise<number> {

    this.validateStatusFilters(filters);
    const where: Record<string, unknown> = { projectId: filters.projectId };
    if (filters.phaseId) where.phaseId = filters.phaseId;
    if (filters.status) {
      where.status = filters.status;
    } else if (filters.statuses && filters.statuses.length > 0) {
      where.status = { in: filters.statuses };
    }
    return this.prisma.task.count({ where });
  }


  private validateStatusFilters(filters: { status?: TaskStatus; statuses?: TaskStatus[] }): void {

    if (filters.status && filters.statuses !== undefined) {
      throw new BadRequestException('Use either status or statuses, not both');
    }

    if (filters.statuses !== undefined && filters.statuses.length === 0) {
      throw new BadRequestException('statuses must contain at least one status');
    }

    if (filters.statuses?.some((status) => !Object.values(TaskStatus).includes(status))) {
      throw new BadRequestException('statuses contains an invalid task status');
    }
  }


  async findOne(id: string) {

    const task = await this.prisma.task.findUnique({
      where: { id },
      include: TASK_INCLUDE,
    });

    if (!task) {
      throw new NotFoundException(`Task ${id} not found`);
    }

    return withReservation(task);
  }


  async update(id: string, projectId: string, dto: UpdateTaskDto, user: AuthUser) {

    const { existing, task } = await this.prisma.$transaction(async (tx) => {
      const existing = await this.lockForWrite(tx, id, projectId, dto.reservationSince, user);
      const isCompleting = dto.status === TaskStatus.DONE && existing.status !== TaskStatus.DONE;

      const task = await tx.task.update({
        where: { id },
        data: {
          phaseId: dto.phaseId,
          title: dto.title,
          description: dto.description,
          status: dto.status,
          priority: dto.priority,
          assigneeId: dto.assigneeId,
          dueDate: dto.dueDate,
          completionNotes: dto.completionNotes,
          completedAt: isCompleting ? new Date() : undefined,
          updatedByUserId: user.userId,
          ...(isClosed(dto.status) ? NO_RESERVATION : {}),
        },
        include: TASK_INCLUDE,
      });

      return { existing, task };
    });

    const statusChanged = dto.status !== undefined && dto.status !== existing.status;

    if (statusChanged) {
      await this.audit.recordForUser(user, 'task.status_changed', 'task', task.id, task.projectId, {
        from: existing.status,
        to: task.status,
      });
    } else {
      await this.audit.recordForUser(user, 'task.updated', 'task', task.id, task.projectId);
    }

    const phasesToRecompute = new Set<string>([task.phaseId]);

    if (dto.phaseId && dto.phaseId !== existing.phaseId) {
      phasesToRecompute.add(existing.phaseId);
    }

    for (const phaseId of phasesToRecompute) {
      await this.recomputePhaseStatus(phaseId);
    }

    await this.recomputeProjectStatus(task.projectId);

    return withReservation(task);
  }


  async delete(id: string, projectId: string, reservationSince: SeenSince, user: AuthUser) {

    const task = await this.prisma.$transaction(async (tx) => {
      const existing = await this.lockForWrite(tx, id, projectId, reservationSince, user);

      await tx.task.delete({ where: { id } });

      return existing;
    });

    await this.audit.recordForUser(user, 'task.deleted', 'task', task.id, task.projectId, {
      title: task.title,
    });

    await this.recomputePhaseStatus(task.phaseId);
    await this.recomputeProjectStatus(task.projectId);
  }


  async reserve(id: string, projectId: string, agentLabel: string, user: AuthUser) {

    const tokenId = requireMcpToken(user);

    const { task, alreadyOwned, reservation } = await this.prisma.$transaction(async (tx) => {
      const { task, now, reservation: current } = await this.lockTask(tx, id, projectId);

      if (isClosed(task.status)) {
        throw new ConflictException({ error: 'TASK_CLOSED', message: `Task ${id} is ${task.status}.` });
      }

      if (current && !isHolder(task, tokenId, agentLabel)) {
        throw taskReserved(id, current);
      }

      const reservedUntil = new Date(now.getTime() + RESERVATION_MS);
      const updated = await tx.task.update({
        where: { id },
        data: current
          ? { reservedUntil }
          : {
              reservedAt: now,
              reservedUntil,
              reservedByLabel: agentLabel,
              reservedByUserId: user.userId,
              reservedByTokenId: tokenId,
            },
        include: RESERVATION_RELATIONS,
      });

      return { task, alreadyOwned: current !== null, reservation: withReservation(updated, now).reservation };
    });

    await this.audit.recordForUser(user, 'task.reserved', 'task', id, task.projectId, {
      agentLabel,
      until: reservation?.until.toISOString(),
      renewed: alreadyOwned,
    });

    return { taskId: id, alreadyOwned, reservation };
  }


  async release(id: string, projectId: string, agentLabel: string, user: AuthUser): Promise<void> {

    const tokenId = requireMcpToken(user);

    await this.freeTask(id, projectId, (task) => isHolder(task, tokenId, agentLabel));

    await this.audit.recordForUser(user, 'task.released', 'task', id, projectId, { agentLabel });
  }


  async forceRelease(id: string, projectId: string, since: Date, user: AuthUser): Promise<void> {

    const reservation = await this.freeTask(
      id,
      projectId,
      (task) => task.reservedAt?.getTime() === since.getTime(),
    );

    await this.audit.recordForUser(user, 'task.reservation_forced', 'task', id, projectId, {
      agentLabel: reservation.agentLabel,
      tokenName: reservation.tokenName,
      since: since.toISOString(),
    });
  }


  private async freeTask(id: string, projectId: string, isAllowed: (task: ReservableTask) => boolean) {

    return this.prisma.$transaction(async (tx) => {
      const { task, reservation } = await this.lockTask(tx, id, projectId);

      if (!reservation) {
        throw new ConflictException({ error: 'TASK_NOT_RESERVED', message: `Task ${id} is not reserved.` });
      }

      if (!isAllowed(task)) {
        throw taskReserved(id, reservation);
      }

      await tx.task.update({ where: { id }, data: NO_RESERVATION });

      return reservation;
    });
  }


  // Writes carry no label, so the holder is recognised by its token only.
  private async lockForWrite(
    tx: Prisma.TransactionClient,
    id: string,
    projectId: string,
    reservationSince: SeenSince,
    user: AuthUser,
  ) {

    const { task, reservation } = await this.lockTask(tx, id, projectId);

    if (reservation && user.source === 'mcp' && task.reservedByTokenId !== user.mcpTokenId) {
      throw taskReserved(id, reservation);
    }

    if (
      reservation
      && reservationSince !== undefined
      && reservation.since?.getTime() !== reservationSince?.getTime()
    ) {
      throw taskReserved(id, reservation);
    }

    return task;
  }


  // The clock and the row are read after the lock: a request that waited must not decide on stale values.
  private async lockTask(tx: Prisma.TransactionClient, id: string, projectId: string) {

    const [locked] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM tasks WHERE id = ${id} AND project_id = ${projectId} FOR UPDATE`;

    const now = new Date();
    const task = locked
      ? await tx.task.findUnique({ where: { id }, include: RESERVATION_RELATIONS })
      : null;

    if (!task) {
      throw new NotFoundException(`Task ${id} not found`);
    }

    return { task, now, reservation: withReservation(task, now).reservation };
  }


  private async recomputePhaseStatus(phaseId: string): Promise<void> {

    const tasks = await this.prisma.task.findMany({
      where: { phaseId },
      select: { status: true },
    });

    if (tasks.length === 0) return;

    let status: string;
    const statuses = tasks.map((t) => t.status);

    if (statuses.every((s) => s === 'done' || s === 'cancelled')) {
      status = 'completed';
    } else if (statuses.some((s) => s === 'blocked')) {
      status = 'blocked';
    } else if (statuses.some((s) => s === 'in_progress')) {
      status = 'in_progress';
    } else {
      status = 'planned';
    }

    await this.prisma.phase.update({ where: { id: phaseId }, data: { status } });
  }


  private async recomputeProjectStatus(projectId: string): Promise<void> {

    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { status: true },
    });

    if (!project || project.status === 'paused') return;

    const phases = await this.prisma.phase.findMany({
      where: { projectId },
      select: { status: true },
    });

    if (phases.length === 0) return;

    const allCompleted = phases.every((p) => p.status === 'completed');

    if (allCompleted) {
      await this.prisma.project.update({ where: { id: projectId }, data: { status: 'completed' } });
    } else if (project.status === 'completed') {
      await this.prisma.project.update({ where: { id: projectId }, data: { status: 'active' } });
    }
  }
}
