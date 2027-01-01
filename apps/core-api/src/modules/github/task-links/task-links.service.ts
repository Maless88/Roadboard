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


/** `owner/repo` in lower case (GitHub ignores case), or null when the URL is not a github.com repository. */
export function repoKey(repoUrl: string | null): string | null {

  const ref = parseGithubRepo(repoUrl);

  return ref ? `${ref.owner}/${ref.repo}`.toLowerCase() : null;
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

    try {

      return await this.prisma.$transaction(async (tx) => {

        // Serialises concurrent link creations on the same task (only creation takes this lock).
        const tasks = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM tasks WHERE id = ${taskId} AND project_id = ${projectId} FOR UPDATE`;

        if (tasks.length === 0) {
          throw new NotFoundException('Task not found in this project.');
        }

        // Keeps the repository and its URL as read here until the link is committed.
        const [repository] = await tx.$queryRaw<Array<{ id: string; name: string; repoUrl: string | null }>>`
          SELECT id, name, repo_url AS "repoUrl" FROM code_repositories
          WHERE id = ${dto.repositoryId} AND project_id = ${projectId} FOR SHARE`;

        if (!repository) {
          throw new NotFoundException('Repository not found in this project.');
        }

        const key = repoKey(repository.repoUrl);

        if (!key) {
          throw new BadRequestException('This repository has no github.com URL.');
        }

        const links = await tx.taskExternalLink.findMany({
          where: { taskId },
          select: { repositoryId: true, kind: true, number: true, repository: { select: { repoUrl: true } } },
        });

        // A project can attach the same GitHub repository twice, so compare the repository itself too.
        const duplicate = links.some((link) => link.kind === dto.kind && link.number === dto.number
          && (link.repositoryId === repository.id || repoKey(link.repository.repoUrl) === key));

        if (duplicate) {
          throw new ConflictException(DUPLICATE_MESSAGE);
        }

        if (links.length >= MAX_LINKS_PER_TASK) {
          throw new ConflictException(`A task can have at most ${MAX_LINKS_PER_TASK} GitHub links.`);
        }

        const row = await tx.taskExternalLink.create({
          data: {
            taskId,
            projectId,
            repositoryId: repository.id,
            kind: dto.kind,
            number: dto.number,
            createdByUserId: userId,
          },
        });

        return toTaskLinkView({ ...row, repository });
      });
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
