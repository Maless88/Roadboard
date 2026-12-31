import { describe, expect, it } from 'vitest';

import { isGithubPath } from './configure-app';


describe('isGithubPath', () => {

  it.each([
    ['/github', true],
    ['/github/credential', true],
    ['/github/credential?x=1', true],
    ['/github?x=1', true],
    ['/githubx', false],
    ['/githubx/credential', false],
    ['/api/github/credential', false],
    ['/%67ithub/credential', false],
    ['', false],
  ])('%s -> %s', (url, expected) => {

    expect(isGithubPath(url)).toBe(expected);
  });
});
