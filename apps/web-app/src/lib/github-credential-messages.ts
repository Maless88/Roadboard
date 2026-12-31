import type { Dictionary } from './i18n/types';


/**
 * Fixed text for a failed save, chosen from the HTTP status only: never the server's message,
 * so neither the token nor an upstream GitHub message can reach the page.
 */
export function githubSaveErrorMessage(dict: Dictionary, status: number): string {

  const t = dict.settingsGithub;

  if (status === 0) return t.errorNetwork;
  if (status === 400) return t.errorRejected;
  if (status === 401) return t.errorUnauthenticated;
  if (status === 502) return t.errorUnreachable;
  if (status === 503) return t.errorUnavailable;

  return t.errorGeneric(status);
}
