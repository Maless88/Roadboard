import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaClient } from '@roadboard/database';
import { GrantType } from '@roadboard/domain';
import { optionalEnv } from '@roadboard/config';
import { GRANT_RESOURCE_KEY, type GrantResourceType, REQUIRED_GRANT_KEY } from './require-grant.decorator';


interface GrantCheckResponse {
  allowed: boolean;
}


interface AuthenticatedUser {
  sessionId: string;
  userId: string;
  username: string;
  displayName: string;
  expiresAt: string;
}


@Injectable()
export class GrantCheckGuard implements CanActivate {

  private readonly logger = new Logger(GrantCheckGuard.name);
  private readonly authAccessHost: string;
  private readonly authAccessPort: string;

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject('PRISMA') private readonly prisma: PrismaClient,
  ) {

    this.authAccessHost = optionalEnv('AUTH_ACCESS_HOST', 'localhost');
    this.authAccessPort = optionalEnv('AUTH_ACCESS_PORT', '4002');
  }


  async canActivate(context: ExecutionContext): Promise<boolean> {

    const requiredGrant = this.reflector.getAllAndOverride<GrantType | undefined>(
      REQUIRED_GRANT_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!requiredGrant) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const user = request.user as AuthenticatedUser | undefined;

    if (!user) {
      throw new ForbiddenException('User not authenticated');
    }

    const resource = this.reflector.getAllAndOverride<GrantResourceType | undefined>(
      GRANT_RESOURCE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const projectId = await this.resolveProjectId(request, resource);

    // The only path that skips the grant check: the route carries no projectId anywhere and no
    // bare :id (e.g. a list endpoint called without a projectId filter).
    if (projectId === undefined) {
      return true;
    }

    try {

      const url = new URL(`http://${this.authAccessHost}:${this.authAccessPort}/grants/check`);
      url.searchParams.set('projectId', projectId);
      url.searchParams.set('subjectType', 'user');
      url.searchParams.set('subjectId', user.userId);
      url.searchParams.set('grantType', requiredGrant);

      const response = await fetch(url.toString());

      if (!response.ok) {
        throw new ForbiddenException('Grant check failed');
      }

      const data = (await response.json()) as GrantCheckResponse;

      if (!data.allowed) {
        this.logger.warn('Grant check failed', { requiredGrant, projectId, subjectId: user.userId });
        throw new ForbiddenException({
          message: 'Insufficient permissions',
          requiredGrant,
          projectId,
        });
      }

      return true;
    } catch (error) {

      if (error instanceof ForbiddenException) {
        throw error;
      }

      throw new ForbiddenException('Grant check service unavailable');
    }
  }


  /**
   * The project the request acts on. Candidates: every present `projectId` in params, query and
   * (plain-object) body, plus the project of a bare `params.id` when there is no
   * `params.projectId`, looked up only in the table the controller declares with `@GrantResource`. All candidates must agree; a present `projectId` must be a non-empty
   * string. Returns `undefined` only when there is no candidate at all.
   */
  private async resolveProjectId(
    request: Record<string, unknown>,
    resource: GrantResourceType | undefined,
  ): Promise<string | undefined> {

    const params = asRecord(request.params);
    const query = asRecord(request.query);
    const body = isPlainObject(request.body) ? request.body : undefined;

    const candidates: string[] = [];

    // Shape first (400), then the :id lookup (403 when unknown), then the match (400).
    for (const container of [params, query, body]) {

      if (!container || !Object.hasOwn(container, 'projectId')) {
        continue;
      }

      const value = container.projectId;

      if (typeof value !== 'string' || value.length === 0) {
        throw new BadRequestException('projectId must be a non-empty string.');
      }

      candidates.push(value);
    }

    if (params && !Object.hasOwn(params, 'projectId') && typeof params.id === 'string') {
      candidates.push(await this.resolveResourceProject(resource, params.id));
    }

    if (candidates.length === 0) {
      return undefined;
    }

    if (candidates.some((candidate) => candidate !== candidates[0])) {
      throw new BadRequestException('projectId does not match the resource.');
    }

    return candidates[0];
  }


  // Resolve via DB when only a resource ID is in params (e.g. PATCH /tasks/:id). Only the table the
  // route declares is searched: ids are client-supplied, so a first-match lookup across tables
  // would let a project created with another resource's id decide the grant check.
  private async resolveResourceProject(resource: GrantResourceType | undefined, id: string): Promise<string> {

    const lookups: Record<GrantResourceType, () => Promise<{ projectId: string } | null>> = {
      project: async () => {
        const project = await this.prisma.project.findUnique({ where: { id }, select: { id: true } });
        return project ? { projectId: project.id } : null;
      },
      task: () => this.prisma.task.findUnique({ where: { id }, select: { projectId: true } }),
      phase: () => this.prisma.phase.findUnique({ where: { id }, select: { projectId: true } }),
      decision: () => this.prisma.decision.findUnique({ where: { id }, select: { projectId: true } }),
      memory: () => this.prisma.memoryEntry.findUnique({ where: { id }, select: { projectId: true } }),
    };

    // Fail closed: an undeclared resource type, or an id that matches no row of the declared
    // table, must not silently bypass the grant check.
    const lookup = resource ? lookups[resource] : undefined;
    const row = lookup ? await lookup().catch(() => null) : null;

    if (!row) {
      throw new ForbiddenException('Unable to resolve project for grant check');
    }

    return row.projectId;
  }
}


function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}


// JSON bodies only: Buffers (octet-stream), streams, arrays and multipart values are not candidates.
function isPlainObject(value: unknown): value is Record<string, unknown> {

  if (value === null || typeof value !== 'object') {
    return false;
  }

  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
}
