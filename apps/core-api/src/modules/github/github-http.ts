/**
 * GitHub REST calls made with a user's personal token go through here. GET only, no retry, no redirect
 * following.
 *
 * Secrets discipline: the token is placed only in the `Authorization` header. A failed request becomes
 * `{ type: 'network' }`; a body that cannot be read or parsed becomes `body: undefined`, with status
 * and headers kept. Nothing here logs or returns the request headers or the error object. `body` is
 * the upstream JSON as received: callers read only the fields they need from it and never return or
 * log the body itself.
 */


export interface GithubResponseHeaders {
  rateLimitRemaining: string | null;
  rateLimitReset: string | null;
  retryAfter: string | null;
}


export type GithubResponse =
  | { type: 'response'; status: number; headers: GithubResponseHeaders; body: unknown | undefined }
  | { type: 'network' };


export const DEFAULT_GITHUB_API_URL = 'https://api.github.com';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);
const DEFAULT_RETRY_AFTER_SECONDS = 60;


/**
 * Base URL from `GITHUB_API_URL`, read on every call. `https:` only, except `http:` on a loopback
 * host (test fakes). Anything else returns null and nothing is sent.
 */
function resolveBaseUrl(): string | null {

  const raw = process.env.GITHUB_API_URL || DEFAULT_GITHUB_API_URL;
  let url: URL;

  try {

    url = new URL(raw);
  } catch {

    return null;
  }

  if (url.username || url.password || url.search || url.hash) {
    return null;
  }

  const allowed = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname));

  if (!allowed) {
    return null;
  }

  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}


export async function githubGet(path: string, token: string, timeoutMs = 10_000): Promise<GithubResponse> {

  const base = resolveBaseUrl();

  if (base === null || !path.startsWith('/')) {
    return { type: 'network' };
  }

  try {

    const res = await fetch(`${base}${path}`, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'RoadBoard',
        Authorization: `Bearer ${token}`,
      },
    });

    let body: unknown | undefined;

    // A body that cannot be read or parsed must not hide the status and the headers.
    try {

      const text = await res.text();
      body = text.length > 0 ? JSON.parse(text) : undefined;
    } catch {

      body = undefined;
    }

    return {
      type: 'response',
      status: res.status,
      headers: {
        rateLimitRemaining: res.headers.get('x-ratelimit-remaining'),
        rateLimitReset: res.headers.get('x-ratelimit-reset'),
        retryAfter: res.headers.get('retry-after'),
      },
      body,
    };
  } catch {

    return { type: 'network' };
  }
}


/**
 * Primary or secondary GitHub rate limit. The upstream `message` is only tested, never returned.
 */
export function isRateLimited(res: GithubResponse): boolean {

  if (res.type !== 'response') {
    return false;
  }

  if (res.status === 429) {
    return true;
  }

  if (res.status !== 403) {
    return false;
  }

  if (res.headers.rateLimitRemaining !== null && res.headers.rateLimitRemaining.trim() === '0') {
    return true;
  }

  if (res.headers.retryAfter !== null) {
    return true;
  }

  const body = res.body;

  if (body !== null && typeof body === 'object') {
    const message = (body as { message?: unknown }).message;

    return typeof message === 'string' && message.toLowerCase().includes('rate limit');
  }

  return false;
}


/**
 * Seconds to wait: numeric `retry-after`, else `x-ratelimit-reset` (epoch seconds) minus now,
 * else 60.
 */
export function retryAfterSeconds(res: GithubResponse, nowMs: number = Date.now()): number {

  if (res.type !== 'response') {
    return DEFAULT_RETRY_AFTER_SECONDS;
  }

  const retryAfter = res.headers.retryAfter?.trim() ?? '';

  if (/^\d+$/.test(retryAfter)) {
    return Number(retryAfter);
  }

  const reset = res.headers.rateLimitReset?.trim() ?? '';

  if (/^\d+$/.test(reset)) {
    return Math.max(0, Number(reset) - Math.floor(nowMs / 1000));
  }

  return DEFAULT_RETRY_AFTER_SECONDS;
}
