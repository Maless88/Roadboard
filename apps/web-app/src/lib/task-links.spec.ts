import { describe, expect, it } from 'vitest';

import { enDict } from './i18n/en';
import { itDict } from './i18n/it';
import {
  currentLinkStatus, linkRepositoryOptions, parseGithubRepoUrl, taskLinkErrorMessage, taskLinkRefreshErrorMessage,
} from './task-links';


describe('parseGithubRepoUrl', () => {

  it('accepts github.com URLs and drops .git', () => {
    expect(parseGithubRepoUrl('https://github.com/acme/widgets.git')).toEqual({ owner: 'acme', repo: 'widgets' });
    expect(parseGithubRepoUrl('https://github.com/acme/widgets/')).toEqual({ owner: 'acme', repo: 'widgets' });
  });

  it('applies the 100-character limit after removing .git', () => {
    const name = 'b'.repeat(100);
    expect(parseGithubRepoUrl(`https://github.com/a/${name}.git`)).toEqual({ owner: 'a', repo: name });
    expect(parseGithubRepoUrl(`https://github.com/a/${name}b`)).toBeNull();
    expect(parseGithubRepoUrl(`https://github.com/a/${name}b.git`)).toBeNull();
  });

  it.each([
    'http://github.com/a/b', 'https://gitlab.com/a/b', 'https://github.com/a/..', 'https://github.com/a/b?x',
    'https://u@github.com/a/b', 'https://github.com:443/a/b', 'https://github.com/a/.git', '',
  ])('rejects %s', (url) => {
    expect(parseGithubRepoUrl(url)).toBeNull();
    expect(parseGithubRepoUrl(null)).toBeNull();
  });
});


describe('linkRepositoryOptions', () => {

  it('keeps only repositories whose URL parses', () => {
    expect(linkRepositoryOptions([
      { id: '1', repoUrl: 'https://github.com/acme/a' },
      { id: '2', repoUrl: 'https://gitlab.com/acme/b' },
      { id: '3', repoUrl: null },
    ])).toEqual([{ id: '1', label: 'acme/a' }]);
  });
});


describe('taskLinkErrorMessage', () => {

  it('shows the 403 text in en and it', () => {
    expect(taskLinkErrorMessage(enDict, 403)).toBe('You do not have write access to this project.');
    expect(taskLinkErrorMessage(itDict, 403)).toBe(itDict.taskLinks.errorForbidden);
  });

  it.each([0, 400, 401, 403, 404, 409, 500])('status %s has a distinct non-empty text per locale', (status) => {
    expect(taskLinkErrorMessage(enDict, status)).not.toBe('');
    expect(taskLinkErrorMessage(itDict, status)).not.toBe(taskLinkErrorMessage(enDict, status));
  });
});


describe('taskLinkRefreshErrorMessage', () => {

  it('has its own texts for 403 and 409', () => {
    expect(taskLinkRefreshErrorMessage(enDict, 403)).toBe(enDict.taskLinks.refreshForbidden);
    expect(taskLinkRefreshErrorMessage(enDict, 409)).toBe(enDict.taskLinks.refreshRunning);
  });

  it.each([0, 401, 403, 404, 409, 500])('status %s has a distinct non-empty text per locale', (status) => {
    expect(taskLinkRefreshErrorMessage(enDict, status)).not.toBe('');
    expect(taskLinkRefreshErrorMessage(itDict, status)).not.toBe(taskLinkRefreshErrorMessage(enDict, status));
  });
});


describe('currentLinkStatus', () => {

  const ok = { linkId: 'l', result: 'ok' as const, repo: 'acme/widgets', title: 'A title', state: 'merged' as const };

  it('gives the status only for the repository the link points to now, ignoring case', () => {
    expect(currentLinkStatus({ owner: 'Acme', repo: 'Widgets' }, ok)).toBe(ok);
    expect(currentLinkStatus({ owner: 'acme', repo: 'other' }, ok)).toBeNull();
    expect(currentLinkStatus({ owner: null, repo: null }, ok)).toBeNull();
  });

  it('gives nothing without an ok result', () => {
    expect(currentLinkStatus({ owner: 'acme', repo: 'widgets' }, undefined)).toBeNull();
    expect(currentLinkStatus({ owner: 'acme', repo: 'widgets' }, { linkId: 'l', result: 'error' })).toBeNull();
  });
});
