import { randomUUID } from 'node:crypto';

import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma, PrismaClient } from '@roadboard/database';
import { GrantSubjectType, GrantType, TeamMembershipStatus } from '@roadboard/domain';
import {
  PortableError,
  buildDocument,
  copyName,
  copySlug,
  parseDocument,
  serialiseDocument,
  type Generator,
  type Includes,
  type PortableDocument,
} from '@roadboard/portable-project';
import type { AuthUser } from '../../../common/auth-user';
import { PortableHttpException } from '../../../common/portable-http.exception';
import { AuditService } from '../../audit/audit.service';


const IMPORT_TX_TIMEOUT_MS = 120_000;
const MAX_SLUG_RETRIES = 3;


export interface ExportPreview {
  name: string;
  slug: string;
  counts: { phases: number; tasks: number; decisions: number; memory: number; completionNotes: number };
}


export interface ExportOverrides {
  generator?: Generator;
  exportedAt?: Date;
}


export interface ExportedFile {
  fileName: string;
  bytes: Buffer;
}


export interface ImportPreview {
  name: string;
  slug: string;
  proposedName: string;
  proposedSlug: string;
  includes: Includes;
  counts: { phases: number; tasks: number; decisions: number; memory: number };
}


export interface ImportedProject {
  id: string;
  name: string;
  slug: string;
}


// Contract §File: `<file-slug>.roadboard.json`.
export function portableFileName(slug: string): string {

  const fileSlug = slug
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);

  return `${fileSlug || 'project'}.roadboard.json`;
}


function isSlugConflict(error: unknown): boolean {

  const e = error as { code?: unknown; meta?: { target?: unknown } } | null;

  return e?.code === 'P2002' && JSON.stringify(e.meta?.target ?? '').includes('slug');
}


@Injectable()
export class PortableProjectService {

  private readonly logger = new Logger(PortableProjectService.name);


  constructor(
    @Inject('PRISMA') private readonly prisma: PrismaClient,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}


  async exportPreview(projectId: string): Promise<ExportPreview> {

    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { name: true, slug: true },
    });

    if (!project) {
      throw new NotFoundException('Project not found');
    }

    const [phases, tasks, decisions, memory, completionNotes] = await Promise.all([
      this.prisma.phase.count({ where: { projectId } }),
      this.prisma.task.count({ where: { projectId } }),
      this.prisma.decision.count({ where: { projectId } }),
      this.prisma.memoryEntry.count({ where: { projectId } }),
      this.prisma.task.count({ where: { projectId, completionNotes: { not: null } } }),
    ]);

    return { name: project.name, slug: project.slug, counts: { phases, tasks, decisions, memory, completionNotes } };
  }


  // `overrides` exist for tests only (the HTTP route never passes them).
  async exportProject(projectId: string, includes: Includes, overrides: ExportOverrides = {}): Promise<ExportedFile> {

    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, name: true, slug: true, description: true, status: true },
    });

    if (!project) {
      throw new NotFoundException('Project not found');
    }

    const [phases, tasks, decisions, memory] = await Promise.all([
      this.prisma.phase.findMany({
        where: { projectId },
        select: {
          id: true, projectId: true, decisionId: true, title: true, description: true, orderIndex: true,
          status: true, startDate: true, endDate: true, createdAt: true,
        },
      }),
      this.prisma.task.findMany({
        where: { projectId },
        select: {
          id: true, projectId: true, phaseId: true, title: true, description: true, status: true, priority: true,
          dueDate: true, completionNotes: includes.completionNotes, completedAt: true, createdAt: true,
        },
      }),
      includes.decisions
        ? this.prisma.decision.findMany({
          where: { projectId },
          select: {
            id: true, projectId: true, title: true, summary: true, rationale: true, outcome: true, status: true,
            impactLevel: true, resolvedAt: true, createdAt: true,
          },
        })
        : Promise.resolve([]),
      includes.memory
        ? this.prisma.memoryEntry.findMany({
          where: { projectId },
          select: { id: true, projectId: true, type: true, title: true, body: true, createdAt: true },
        })
        : Promise.resolve([]),
    ]);

    let doc: PortableDocument;

    try {
      doc = buildDocument(
        {
          project,
          phases,
          tasks: tasks.map((t) => ({ ...t, completionNotes: t.completionNotes ?? null })),
          decisions,
          memory,
        },
        {
          includes,
          exportedAt: overrides.exportedAt ?? new Date(),
          generator: overrides.generator ?? 'roadboard',
        },
      );
    } catch (error) {

      if (error instanceof PortableError) {
        throw new PortableHttpException(error, HttpStatus.UNPROCESSABLE_ENTITY);
      }

      throw error;
    }

    return {
      fileName: portableFileName(project.slug),
      bytes: Buffer.from(serialiseDocument(doc), 'utf8'),
    };
  }


  async importPreview(bytes: Uint8Array, teamId: string, user: AuthUser): Promise<ImportPreview> {

    await this.assertActiveMember(teamId, user.userId);
    const doc = this.parse(bytes);
    const [proposedName, proposedSlug] = await Promise.all([
      copyName(doc.project.name, async (c) => (await this.prisma.project.count({ where: { name: c } })) > 0),
      copySlug(doc.project.slug, async (c) => (await this.prisma.project.count({ where: { slug: c } })) > 0),
    ]);

    return {
      name: doc.project.name,
      slug: doc.project.slug,
      proposedName,
      proposedSlug,
      includes: doc.includes,
      counts: {
        phases: doc.phases.length,
        tasks: doc.tasks.length,
        decisions: doc.decisions.length,
        memory: doc.memory.length,
      },
    };
  }


  async importProject(bytes: Uint8Array, teamId: string, user: AuthUser): Promise<ImportedProject> {

    await this.assertActiveMember(teamId, user.userId);

    // Whole-file validation (U+0000 included) before any write.
    const doc = this.parse(bytes);
    let created: ImportedProject | undefined;

    for (let attempt = 0; created === undefined; attempt++) {

      try {
        created = await this.prisma.$transaction(
          (tx) => this.writeImport(tx, doc, teamId, user.userId),
          { timeout: IMPORT_TX_TIMEOUT_MS },
        );
      } catch (error) {

        if (isSlugConflict(error) && attempt < MAX_SLUG_RETRIES) {
          continue;
        }

        if (error instanceof HttpException) {
          throw error;
        }

        // Never log the error itself: a Prisma message may echo row values from the file.
        const code = (error as { code?: unknown } | null)?.code;
        this.logger.error(`project import failed (${(error as Error)?.name ?? 'Error'}${typeof code === 'string' ? ` ${code}` : ''})`);
        throw new InternalServerErrorException('Project import failed');
      }
    }

    try {
      await this.audit.recordForUser(user, 'project.imported', 'project', created.id, created.id, {
        phases: doc.phases.length,
        tasks: doc.tasks.length,
        decisions: doc.decisions.length,
        memory: doc.memory.length,
      });
    } catch (error) {

      // The import is committed: report success anyway (a 500 here invites a duplicate re-import).
      this.logger.error(`audit record for project.imported failed (${(error as Error)?.name ?? 'Error'})`);
    }

    return created;
  }


  private async assertActiveMember(teamId: string, userId: string): Promise<void> {

    const membership = await this.prisma.teamMembership.findFirst({
      where: { teamId, userId, status: TeamMembershipStatus.ACTIVE },
      select: { id: true },
    });

    if (!membership) {
      throw new ForbiddenException('Not an active member of the target team');
    }
  }


  private parse(bytes: Uint8Array): PortableDocument {

    try {
      return parseDocument(bytes);
    } catch (error) {

      if (error instanceof PortableError) {
        throw new PortableHttpException(error, HttpStatus.BAD_REQUEST);
      }

      throw error;
    }
  }


  private async writeImport(
    tx: Prisma.TransactionClient,
    doc: PortableDocument,
    teamId: string,
    userId: string,
  ): Promise<ImportedProject> {

    const [name, slug] = await Promise.all([
      copyName(doc.project.name, async (c) => (await tx.project.count({ where: { name: c } })) > 0),
      copySlug(doc.project.slug, async (c) => (await tx.project.count({ where: { slug: c } })) > 0),
    ]);

    const projectId = randomUUID();
    const base = Date.now();
    // Contract §Ordering: created_at strictly increasing in file order within each array.
    const at = (n: number): Date => new Date(base + n);
    const ts = (v: string | null): Date | null => (v === null ? null : new Date(v));
    const audit = { createdByUserId: userId, updatedByUserId: userId };

    await tx.project.create({
      data: {
        id: projectId,
        name,
        slug,
        description: doc.project.description,
        status: doc.project.status,
        ownerTeamId: teamId,
        ownerUserId: userId,
      },
    });

    // Same two grants as ProjectsService.create().
    await tx.projectGrant.createMany({
      data: [
        {
          projectId,
          subjectType: GrantSubjectType.TEAM,
          subjectId: teamId,
          grantType: GrantType.PROJECT_ADMIN,
          grantedByUserId: userId,
        },
        {
          projectId,
          subjectType: GrantSubjectType.USER,
          subjectId: userId,
          grantType: GrantType.PROJECT_ADMIN,
          grantedByUserId: userId,
        },
      ],
    });

    // IDs generated before insertion: refs never depend on returned row order.
    const decisionIds = new Map(doc.decisions.map((d) => [d.ref, randomUUID()]));
    const phaseIds = new Map(doc.phases.map((p) => [p.ref, randomUUID()]));

    if (doc.decisions.length > 0) {
      await tx.decision.createMany({
        data: doc.decisions.map((d, n) => ({
          id: decisionIds.get(d.ref) as string,
          projectId,
          title: d.title,
          summary: d.summary,
          rationale: d.rationale,
          outcome: d.outcome,
          status: d.status,
          impactLevel: d.impactLevel,
          resolvedAt: ts(d.resolvedAt),
          ...audit,
          createdAt: at(n),
        })),
      });
    }

    if (doc.phases.length > 0) {
      await tx.phase.createMany({
        data: doc.phases.map((p, n) => ({
          id: phaseIds.get(p.ref) as string,
          projectId,
          decisionId: p.decisionRef === null ? null : (decisionIds.get(p.decisionRef) as string),
          title: p.title,
          description: p.description,
          orderIndex: p.orderIndex,
          status: p.status,
          startDate: ts(p.startDate),
          endDate: ts(p.endDate),
          ...audit,
          createdAt: at(n),
        })),
      });
    }

    if (doc.tasks.length > 0) {
      await tx.task.createMany({
        data: doc.tasks.map((t, n) => ({
          id: randomUUID(),
          projectId,
          phaseId: phaseIds.get(t.phaseRef) as string,
          title: t.title,
          description: t.description,
          status: t.status,
          priority: t.priority,
          assigneeId: null,
          dueDate: ts(t.dueDate),
          completionNotes: t.completionNotes,
          completedAt: ts(t.completedAt),
          ...audit,
          createdAt: at(n),
        })),
      });
    }

    if (doc.memory.length > 0) {
      await tx.memoryEntry.createMany({
        data: doc.memory.map((m, n) => ({
          id: randomUUID(),
          projectId,
          type: m.type,
          title: m.title,
          body: m.body,
          ...audit,
          createdAt: at(n),
        })),
      });
    }

    return { id: projectId, name, slug };
  }
}
