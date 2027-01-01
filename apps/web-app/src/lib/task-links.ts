import type { TaskGithubLink, TaskLinkRefreshResult } from './api';
import type { Dictionary } from './i18n/types';


// Mirrors core-api `parseGithubRepo` (modules/github/github-repo.ts), only to decide which
// repositories the "Link issue/PR" form offers. The API is the authority and answers 400 otherwise.
const REPO_URL = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,104})\/?$/;


export function parseGithubRepoUrl(repoUrl: string | null | undefined): { owner: string; repo: string } | null {

  const match = typeof repoUrl === 'string' ? REPO_URL.exec(repoUrl) : null;

  if (!match) return null;

  const repo = match[2].endsWith('.git') ? match[2].slice(0, -'.git'.length) : match[2];

  if (repo.length > 100 || repo === '' || repo === '.' || repo === '..' || match[2] === '.' || match[2] === '..') return null;

  return { owner: match[1], repo };
}


export interface LinkRepositoryOption {
  id: string;
  label: string;
}


export function linkRepositoryOptions(repositories: Array<{ id: string; repoUrl: string | null }>): LinkRepositoryOption[] {

  return repositories.flatMap((repo) => {
    const ref = parseGithubRepoUrl(repo.repoUrl);
    return ref ? [{ id: repo.id, label: `${ref.owner}/${ref.repo}` }] : [];
  });
}


/** Fixed text chosen from the HTTP status only, never the server's message. */
export function taskLinkErrorMessage(dict: Dictionary, status: number): string {

  const t = dict.taskLinks;

  if (status === 0) return t.errorNetwork;
  if (status === 400) return t.errorBadInput;
  if (status === 401) return t.errorUnauthenticated;
  if (status === 403) return t.errorForbidden;
  if (status === 404) return t.errorNotFound;
  if (status === 409) return t.errorConflict;

  return t.errorGeneric(status);
}


/** Same idea as `taskLinkErrorMessage`, for the "Refresh status" button. */
export function taskLinkRefreshErrorMessage(dict: Dictionary, status: number): string {

  const t = dict.taskLinks;

  if (status === 403) return t.refreshForbidden;
  if (status === 409) return t.refreshRunning;
  if (status === 0 || status === 401 || status === 404) return taskLinkErrorMessage(dict, status);

  return t.refreshFailed(status);
}


/** Title and state to show for a link: only what was read from the repository the link points to now. */
export function currentLinkStatus(
  link: Pick<TaskGithubLink, 'owner' | 'repo'>,
  result: TaskLinkRefreshResult | undefined,
): Extract<TaskLinkRefreshResult, { result: 'ok' }> | null {

  if (result?.result !== 'ok' || !link.owner || !link.repo) return null;

  return result.repo === `${link.owner}/${link.repo}`.toLowerCase() ? result : null;
}
