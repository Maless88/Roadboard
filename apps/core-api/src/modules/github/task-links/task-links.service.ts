import {
  BadRequestException, ConflictException, Inject, Injectable, NotFoundException,
} from '@nestjs/common';
import type { PrismaClient } from '@roadboard/database';

import { githubWebUrl, parseGithubRepo, type GithubLinkKind } from '../github-repo';
import type { CreateTaskLinkDto } from './create-task-link.dto';


export const MAX_LINKS_PER_TASK = 20;

const DUPLICATE_MESSAGE = 'This task is already linked to that issue or pull request.';


export interface TaskLinkView {
  id: string;
  taskId: string;
  repositoryId: string;
  repositoryName: string;
  owner: string | null;
  repo: string | null;
  kind: GithubLinkKind;
  number: number;
  url: string | null;
  createdAt: Date;
}


interface LinkRow {
  id: string;
  taskId: string;
  repositoryId: string;
  kind: string;
  number: number;
  createdAt: Date;
  repository: { name: string; repoUrl: string | null };
}


export function toTaskLinkView(row: LinkRow): TaskLinkView {

  const ref = parseGithubRepo(row.repository.repoUrl);
  const kind = row.kind as GithubLinkKind;

  return {
    id: row.id,
    taskId: row.taskId,
    repositoryId: row.repositoryId,
    repositoryName: row.repository.name,
    owner: ref?.owner ?? null,
    repo: ref?.repo ?? null,
    kind,
    number: row.number,
    url: ref ? githubWebUrl(ref.owner, ref.repo, kind, row.number) : null,
    createdAt: row.createdAt,
  };
}


@Injectable()
export class TaskLinksService {

  constructor(@Inject('PRISMA') private readonly prisma: PrismaClient) {}


  async list(projectId: string): Promise<TaskLinkView[]> {

    const rows = await this.prisma.taskExternalLink.findMany({
      where: { projectId },
      orderBy: [{ taskId: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
      include: { repository: { select: { name: true, repoUrl: true } } },
    });

    return rows.map(toTaskLinkView);
  }


  async create(projectId: string, taskId: string, userId: string, dto: CreateTaskLinkDto): Promise<TaskLinkView> {

    const task = await this.prisma.task.findFirst({ where: { id: taskId, projectId }, select: { id: true } });

    if (!task) {
      throw new NotFoundException('Task not found in this project.');
    }

    const repository = await this.prisma.codeRepository.findFirst({
      where: { id: dto.repositoryId, projectId },
      select: { id: true, name: true, repoUrl: true },
    });

    if (!repository) {
      throw new NotFoundException('Repository not found in this project.');
    }

    if (!parseGithubRepo(repository.repoUrl)) {
      throw new BadRequestException('This repository has no github.com URL.');
    }

    try {

      const row = await this.prisma.$transaction(async (tx) => {

        // Serialises concurrent link/unlink on the same task; does not touch the task's columns.
        const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM tasks WHERE id = ${taskId} FOR UPDATE`;

        if (locked.length === 0) {
          throw new NotFoundException('Task not found in this project.');
        }

        const duplicate = await tx.taskExternalLink.findFirst({
          where: { taskId, repositoryId: repository.id, kind: dto.kind, number: dto.number },
          select: { id: true },
        });

        if (duplicate) {
          throw new ConflictException(DUPLICATE_MESSAGE);
        }

        const count = await tx.taskExternalLink.count({ where: { taskId } });

        if (count >= MAX_LINKS_PER_TASK) {
          throw new ConflictException(`A task can have at most ${MAX_LINKS_PER_TASK} GitHub links.`);
        }

        return tx.taskExternalLink.create({
          data: {
            taskId,
            projectId,
            repositoryId: repository.id,
            kind: dto.kind,
            number: dto.number,
            createdByUserId: userId,
          },
        });
      });

      return toTaskLinkView({ ...row, repository: { name: repository.name, repoUrl: repository.repoUrl } });
    } catch (error) {

      if ((error as { code?: unknown } | null)?.code === 'P2002') {
        throw new ConflictException(DUPLICATE_MESSAGE);
      }

      throw error;
    }
  }


  async remove(projectId: string, taskId: string, linkId: string): Promise<void> {

    const result = await this.prisma.taskExternalLink.deleteMany({ where: { id: linkId, taskId, projectId } });

    if (result.count === 0) {
      throw new NotFoundException('Link not found on this task.');
    }
  }
}
