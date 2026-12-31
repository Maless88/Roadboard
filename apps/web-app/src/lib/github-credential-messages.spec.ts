import { describe, expect, it } from 'vitest';

import { enDict } from './i18n/en';
import { itDict } from './i18n/it';
import { githubSaveErrorMessage } from './github-credential-messages';


describe('githubSaveErrorMessage', () => {

  it.each([
    [0, enDict.settingsGithub.errorNetwork],
    [400, enDict.settingsGithub.errorRejected],
    [401, enDict.settingsGithub.errorUnauthenticated],
    [502, enDict.settingsGithub.errorUnreachable],
    [503, enDict.settingsGithub.errorUnavailable],
    [500, 'The token was not saved (error 500).'],
  ])('en: %s', (status, expected) => {

    expect(githubSaveErrorMessage(enDict, status)).toBe(expected);
  });


  it('it: uses the Italian dictionary', () => {

    expect(githubSaveErrorMessage(itDict, 400)).toBe(itDict.settingsGithub.errorRejected);
    expect(githubSaveErrorMessage(itDict, 418)).toBe('Token non salvato (errore 418).');
  });


  it('every message is distinct per locale', () => {

    for (const dict of [enDict, itDict]) {
      const messages = [0, 400, 401, 502, 503].map((s) => githubSaveErrorMessage(dict, s));
      expect(new Set(messages).size).toBe(messages.length);
    }
  });
});
