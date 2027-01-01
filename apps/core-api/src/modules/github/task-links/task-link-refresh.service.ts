import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { PrismaClient } from '@roadboard/database';

import { GithubCredentialService } from '../github-credential.service';
import { githubGet, isRateLimited, retryAfterSeconds, type GithubResponse } from '../github-http';
import { parseGithubRepo, type GithubLinkKind } from '../github-repo';
import { MAX_LINKS_PER_TASK, repoKey } from './task-links.service';


const TOTAL_BUDGET_MS = 30_000;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_WAIT_SECONDS = 24 * 60 * 60;


export type GithubReadOutcome =
  | { result: 'ok'; title: string; state: 'open' | 'closed' | 'merged' }
  | { result: 'token_rejected' | 'rate_limited' | 'kind_mismatch' | 'unavailable' | 'error' };


export type TaskLinkRefreshResult =
  | { linkId: string; result: 'ok'; repo: string; title: string; state: 'open' | 'closed' | 'merged' }
  | {
    linkId: string;
    result: Exclude<GithubReadOutcome['result'], 'ok'> | 'no_token' | 'repository_unusable' | 'not_attempted';
  };


export interface TaskLinkRefreshView {
  results: TaskLinkRefreshResult[];
  retryAfterSeconds: number | null;
}


/** The order of the checks matters. Only title and state ever leave this function, never a message. */
export function toReadOutcome(kind: GithubLinkKind, token: string, res: GithubResponse): GithubReadOutcome {

  if (res.type !== 'response') {
    return { result: 'error' };
  }

  if (res.status === 401) {
    return { result: 'token_rejected' };
  }

  if (isRateLimited(res)) {
    return { result: 'rate_limited' };
  }

  if (res.status === 404 || res.status === 410 || (res.status === 403 && res.body !== undefined)) {
    return { result: 'unavailable' };
  }

  if (res.status !== 200 || res.body === null || typeof res.body !== 'object') {
    return { result: 'error' };
  }

  if (kind === 'issue' && 'pull_request' in res.body) {
    return { result: 'kind_mismatch' };
  }

  const { title, state, merged_at: mergedAt } = res.body as { title?: unknown; state?: unknown; merged_at?: unknown };

  if (typeof title !== 'string' || title.includes(token) || (state !== 'open' && state !== 'closed')) {
    return { result: 'error' };
  }

  if (kind === 'issue') {
    return { result: 'ok', title, state };
  }

  if (mergedAt !== null && typeof mergedAt !== 'string') {
    return { result: 'error' };
  }

  return { result: 'ok', title, state: mergedAt === null ? state : 'merged' };
}


/** Reads title and state of a task's links with the caller's own token. Nothing read is stored or logged. */
@Injectable()
export class TaskLinkRefreshService {

  // shortcut: in-process, so "one refresh at a time" holds for one API process and is lost on restart.
  private readonly running = new Set<string>();

  // shortcut: in-process (userId -> epoch ms), so the wait holds for one API process and is lost on restart.
  private readonly waitUntil = new Map<string, number>();

  constructor(
    @Inject('PRISMA') private readonly prisma: PrismaClient,
    @Inject(GithubCredentialService) private readonly credentials: GithubCredentialService,
  ) {}


  async refresh(projectId: string, taskId: string, userId: string): Promise<TaskLinkRefreshView> {

    if (this.running.has(userId)) {
      throw new ConflictException('A refresh is already running.');
    }

    this.running.add(userId);

    try {

      return await this.readLinks(projectId, taskId, userId);
    } finally {

      this.running.delete(userId);
    }
  }


  private async readLinks(projectId: string, taskId: string, userId: string): Promise<TaskLinkRefreshView> {

    const task = await this.prisma.task.findFirst({ where: { id: taskId, projectId }, select: { id: true } });

    if (!task) {
      throw new NotFoundException('Task not found in this project.');
    }

    const links = await this.prisma.taskExternalLink.findMany({
      where: { taskId, projectId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: MAX_LINKS_PER_TASK,
      select: { id: true, kind: true, number: true, repository: { select: { repoUrl: true } } },
    });
    const token = await this.credentials.getTokenFor(userId);

    if (token === null) {
      return { results: links.map(({ id }) => ({ linkId: id, result: 'no_token' })), retryAfterSeconds: null };
    }

    const waitMs = (this.waitUntil.get(userId) ?? 0) - Date.now();

    if (waitMs > 0) {
      return {
        results: links.map(({ id }) => ({ linkId: id, result: 'rate_limited' })),
        retryAfterSeconds: Math.ceil(waitMs / 1000),
      };
    }

    this.waitUntil.delete(userId);

    const deadline = Date.now() + TOTAL_BUDGET_MS;
    const results: TaskLinkRefreshResult[] = [];
    let wait: number | null = null;
    let stopped = false;

    for (const link of links) {

      const linkId = link.id;

      if (stopped) {
        results.push({ linkId, result: 'not_attempted' });
        continue;
      }

      const ref = parseGithubRepo(link.repository.repoUrl);
      const repo = repoKey(link.repository.repoUrl);

      if (!ref || !repo) {
        results.push({ linkId, result: 'repository_unusable' });
        continue;
      }

      const remainingMs = deadline - Date.now();

      if (remainingMs <= 0) {
        results.push({ linkId, result: 'not_attempted' });
        continue;
      }

      const kind = link.kind as GithubLinkKind;
      const path = `/repos/${ref.owner}/${ref.repo}/${kind === 'issue' ? 'issues' : 'pulls'}/${link.number}`;
      const res = await githubGet(path, token, Math.min(REQUEST_TIMEOUT_MS, remainingMs));
      const outcome = toReadOutcome(kind, token, res);

      if (outcome.result === 'token_rejected') {
        // What the rejected token read earlier in this request is not returned either.
        results.forEach((earlier, i) => {

          if (earlier.result === 'ok') {
            results[i] = { linkId: earlier.linkId, result: 'token_rejected' };
          }
        });
        results.push({ linkId, result: 'token_rejected' });
        stopped = true;
        continue;
      }

      results.push(outcome.result === 'ok' ? { linkId, repo, ...outcome } : { linkId, result: outcome.result });

      if (outcome.result === 'rate_limited' || (res.type === 'response' && res.headers.rateLimitRemaining?.trim() === '0')) {
        wait = Math.min(MAX_WAIT_SECONDS, Math.max(1, retryAfterSeconds(res)));
        this.waitUntil.set(userId, Date.now() + wait * 1000);
        stopped = true;
      }
    }

    return { results, retryAfterSeconds: wait };
  }
}
