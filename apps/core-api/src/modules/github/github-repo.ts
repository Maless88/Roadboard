/**
 * GitHub repository identity from a stored repository URL. Matches the raw string on purpose:
 * `new URL()` would normalise `:443`, `.`/`..` segments and backslashes into something valid.
 * `owner`/`repo` are safe to put into a later API path (no `/`, `?`, `#`, `%`, `..`).
 */


export interface GithubRepoRef {
  owner: string;
  repo: string;
}


export type GithubLinkKind = 'issue' | 'pull_request';

export const GITHUB_LINK_KINDS: readonly GithubLinkKind[] = ['issue', 'pull_request'];

// 104 = a 100-character name plus `.git`; the name itself is checked after the suffix is removed.
const REPO_URL = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,104})\/?$/;


export function parseGithubRepo(repoUrl: string | null | undefined): GithubRepoRef | null {

  if (typeof repoUrl !== 'string') {
    return null;
  }

  const match = REPO_URL.exec(repoUrl);

  if (!match) {
    return null;
  }

  const owner = match[1];
  const repo = match[2].endsWith('.git') ? match[2].slice(0, -'.git'.length) : match[2];

  if (repo.length > 100 || repo === '' || repo === '.' || repo === '..' || match[2] === '.' || match[2] === '..') {
    return null;
  }

  return { owner, repo };
}


export function githubWebUrl(owner: string, repo: string, kind: GithubLinkKind, number: number): string {

  return `https://github.com/${owner}/${repo}/${kind === 'issue' ? 'issues' : 'pull'}/${number}`;
}
