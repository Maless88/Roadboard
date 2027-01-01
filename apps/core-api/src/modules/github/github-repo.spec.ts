import { describe, expect, it } from 'vitest';

import { githubWebUrl, parseGithubRepo } from './github-repo';


describe('parseGithubRepo', () => {

  const accepted: Array<[string, { owner: string; repo: string }]> = [
    ['https://github.com/acme/widgets', { owner: 'acme', repo: 'widgets' }],
    ['https://github.com/acme/widgets/', { owner: 'acme', repo: 'widgets' }],
    ['https://github.com/acme/widgets.git', { owner: 'acme', repo: 'widgets' }],
    ['https://github.com/acme/widgets.git/', { owner: 'acme', repo: 'widgets' }],
    ['https://github.com/a/b.git', { owner: 'a', repo: 'b' }],
    ['https://github.com/Acme-Co/my.repo_x-1', { owner: 'Acme-Co', repo: 'my.repo_x-1' }],
    ['https://github.com/acme/.github', { owner: 'acme', repo: '.github' }],
    ['https://github.com/acme/a.git.git', { owner: 'acme', repo: 'a.git' }],
  ];

  for (const [url, expected] of accepted) {
    it(`accepts ${url}`, () => {
      expect(parseGithubRepo(url)).toEqual(expected);
    });
  }

  const rejected: Array<[string, string | null | undefined]> = [
    ['http scheme', 'http://github.com/a/b'],
    ['other host', 'https://gitlab.com/a/b'],
    ['www host', 'https://www.github.com/a/b'],
    ['uppercase host', 'https://GITHUB.com/a/b'],
    ['uppercase scheme', 'HTTPS://github.com/a/b'],
    ['ssh form', 'git@github.com:a/b.git'],
    ['ssh url', 'ssh://git@github.com/a/b.git'],
    ['port 443', 'https://github.com:443/a/b'],
    ['empty userinfo', 'https://@github.com/a/b'],
    ['userinfo', 'https://u:p@github.com/a/b'],
    ['extra segment', 'https://github.com/a/b/c'],
    ['issues segment', 'https://github.com/a/b/issues/1'],
    ['dot segment', 'https://github.com/a/./b'],
    ['dotdot segment', 'https://github.com/a/../b'],
    ['repo dot', 'https://github.com/a/.'],
    ['repo dotdot', 'https://github.com/a/..'],
    ['repo only .git', 'https://github.com/a/.git'],
    ['backslash', 'https://github.com/a\\b'],
    ['encoded dot', 'https://github.com/a/%2e%2e'],
    ['encoded slash', 'https://github.com/a%2Fb/c'],
    ['trailing question mark', 'https://github.com/a/b?'],
    ['query', 'https://github.com/a/b?x=1'],
    ['trailing hash', 'https://github.com/a/b#'],
    ['fragment', 'https://github.com/a/b#readme'],
    ['leading whitespace', ' https://github.com/a/b'],
    ['trailing whitespace', 'https://github.com/a/b '],
    ['trailing newline', 'https://github.com/a/b\n'],
    ['owner starts with dash', 'https://github.com/-a/b'],
    ['owner too long', `https://github.com/${'a'.repeat(40)}/b`],
    ['repo too long', `https://github.com/a/${'b'.repeat(101)}`],
    ['repo too long before .git', `https://github.com/a/${'b'.repeat(101)}.git`],
    ['no repo', 'https://github.com/a'],
    ['no owner', 'https://github.com//b'],
    ['empty', ''],
    ['null', null],
    ['undefined', undefined],
  ];

  for (const [label, url] of rejected) {
    it(`rejects ${label}`, () => {
      expect(parseGithubRepo(url)).toBeNull();
    });
  }

  it('accepts the maximum lengths', () => {
    expect(parseGithubRepo(`https://github.com/${'a'.repeat(39)}/${'b'.repeat(100)}`)).toEqual({
      owner: 'a'.repeat(39),
      repo: 'b'.repeat(100),
    });
  });

  it('applies the length limit after removing .git', () => {
    expect(parseGithubRepo(`https://github.com/a/${'b'.repeat(100)}.git`)?.repo).toBe('b'.repeat(100));
  });

  it('never returns the .git suffix', () => {
    expect(parseGithubRepo('https://github.com/a/b.git')?.repo).toBe('b');
  });
});


describe('githubWebUrl', () => {

  it('builds issue and pull URLs', () => {
    expect(githubWebUrl('acme', 'widgets', 'issue', 12)).toBe('https://github.com/acme/widgets/issues/12');
    expect(githubWebUrl('acme', 'widgets', 'pull_request', 7)).toBe('https://github.com/acme/widgets/pull/7');
  });
});
