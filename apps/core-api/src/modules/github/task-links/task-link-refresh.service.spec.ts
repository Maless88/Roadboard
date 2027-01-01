import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@roadboard/database';

import type { GithubCredentialService } from '../github-credential.service';
import { githubGet, type GithubResponse, type GithubResponseHeaders } from '../github-http';
import type { GithubLinkKind } from '../github-repo';
import { TaskLinkRefreshService, toReadOutcome } from './task-link-refresh.service';


vi.mock('../github-http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../github-http')>()),
  githubGet: vi.fn(),
}));

const TOKEN = `github_pat_${'U'.repeat(30)}`;
const ISSUE = { title: 'A title', state: 'open' };
const PULL = { ...ISSUE, merged_at: null };


function response(status: number, body?: unknown, headers: Partial<GithubResponseHeaders> = {}): GithubResponse {

  return {
    type: 'response',
    status,
    headers: { rateLimitRemaining: null, rateLimitReset: null, retryAfter: null, ...headers },
    body,
  };
}


describe('toReadOutcome', () => {

  it.each<[string, GithubLinkKind, GithubResponse, unknown]>([
    ['401', 'issue', response(401, {}), { result: 'token_rejected' }],
    ['401 + remaining 0', 'issue', response(401, {}, { rateLimitRemaining: '0' }), { result: 'token_rejected' }],
    ['401 without a readable body', 'issue', response(401), { result: 'token_rejected' }],
    ['429', 'issue', response(429, {}), { result: 'rate_limited' }],
    ['403 + remaining 0', 'issue', response(403, {}, { rateLimitRemaining: '0' }), { result: 'rate_limited' }],
    ['403 + retry-after', 'issue', response(403, {}, { retryAfter: '5' }), { result: 'rate_limited' }],
    ['403 + rate limit message', 'issue', response(403, { message: 'Secondary rate limit' }), { result: 'rate_limited' }],
    ['403', 'issue', response(403, { message: 'Forbidden' }), { result: 'unavailable' }],
    ['403 without a readable body', 'issue', response(403), { result: 'error' }],
    ['404', 'issue', response(404), { result: 'unavailable' }],
    ['410', 'issue', response(410), { result: 'unavailable' }],
    ['issue number of a pull request', 'issue', response(200, { ...ISSUE, pull_request: {} }), { result: 'kind_mismatch' }],
    ['open issue', 'issue', response(200, { ...ISSUE, body: 'x' }), { result: 'ok', title: 'A title', state: 'open' }],
    ['closed issue', 'issue', response(200, { ...ISSUE, state: 'closed' }), { result: 'ok', title: 'A title', state: 'closed' }],
    ['open pull request', 'pull_request', response(200, PULL), { result: 'ok', title: 'A title', state: 'open' }],
    ['closed pull request', 'pull_request', response(200, { ...PULL, state: 'closed' }), { result: 'ok', title: 'A title', state: 'closed' }],
    [
      'merged pull request', 'pull_request', response(200, { ...PULL, state: 'closed', merged_at: '2026-01-01T00:00:00Z' }),
      { result: 'ok', title: 'A title', state: 'merged' },
    ],
    ['pull request without merged_at', 'pull_request', response(200, ISSUE), { result: 'error' }],
    ['title containing the token', 'issue', response(200, { ...ISSUE, title: `x ${TOKEN} y` }), { result: 'error' }],
    ['title not a string', 'issue', response(200, { ...ISSUE, title: 1 }), { result: 'error' }],
    ['unknown state', 'issue', response(200, { ...ISSUE, state: 'draft' }), { result: 'error' }],
    ['200 without a readable body', 'issue', response(200), { result: 'error' }],
    ['200 with null', 'issue', response(200, null), { result: 'error' }],
    ['301', 'issue', response(301, ISSUE), { result: 'error' }],
    ['500', 'issue', response(500, ISSUE), { result: 'error' }],
    ['network', 'issue', { type: 'network' }, { result: 'error' }],
  ])('%s', (_name, kind, res, expected) => {

    expect(toReadOutcome(kind, TOKEN, res)).toEqual(expected);
  });
});


describe('TaskLinkRefreshService', () => {

  const get = vi.mocked(githubGet);
  let service: TaskLinkRefreshService;
  let links: unknown[];


  function link(id: string, repoUrl: string | null = 'https://github.com/Acme/Widgets.git') {

    return { id, kind: 'issue', number: 7, repository: { repoUrl } };
  }


  beforeEach(() => {

    vi.useFakeTimers();
    get.mockReset();
    links = [link('1'), link('2')];
    service = new TaskLinkRefreshService(
      {
        task: { findFirst: async () => ({ id: 't' }) },
        taskExternalLink: { findMany: async () => links },
      } as unknown as PrismaClient,
      { getTokenFor: async () => TOKEN } as unknown as GithubCredentialService,
    );
  });


  afterEach(() => {

    vi.useRealTimers();
  });


  it('requests the stored spelling and returns the lower-case repository; an unusable URL makes no request', async () => {

    links = [link('1'), link('2', 'https://gitlab.com/a/b')];
    get.mockResolvedValue(response(200, ISSUE));

    expect(await service.refresh('p', 't', 'u')).toEqual({
      results: [
        { linkId: '1', result: 'ok', repo: 'acme/widgets', title: 'A title', state: 'open' },
        { linkId: '2', result: 'repository_unusable' },
      ],
      retryAfterSeconds: null,
    });
    expect(get.mock.calls).toEqual([['/repos/Acme/Widgets/issues/7', TOKEN, 10_000]]);
  });


  it('a 401 stops and takes back what was read before it', async () => {

    links = [link('1'), link('2'), link('3')];
    get.mockResolvedValueOnce(response(200, ISSUE)).mockResolvedValueOnce(response(401));

    expect(await service.refresh('p', 't', 'u')).toEqual({
      results: [
        { linkId: '1', result: 'token_rejected' },
        { linkId: '2', result: 'token_rejected' },
        { linkId: '3', result: 'not_attempted' },
      ],
      retryAfterSeconds: null,
    });
    expect(get).toHaveBeenCalledTimes(2);
  });


  it.each([['0', 1], ['30', 30], ['9'.repeat(400), 86_400]])('limits a retry-after of %s to %s seconds', async (retryAfter, wait) => {

    get.mockResolvedValue(response(429, {}, { retryAfter }));
    expect((await service.refresh('p', 't', 'u')).retryAfterSeconds).toBe(wait);
    expect(get).toHaveBeenCalledTimes(1);

    // Still waiting: no request, the seconds left are rounded up.
    vi.advanceTimersByTime(wait * 1000 - 500);
    expect(await service.refresh('p', 't', 'u')).toEqual({
      results: [{ linkId: '1', result: 'rate_limited' }, { linkId: '2', result: 'rate_limited' }],
      retryAfterSeconds: 1,
    });
    expect(get).toHaveBeenCalledTimes(1);

    // The wait belongs to one user, and ends.
    await service.refresh('p', 't', 'other');
    expect(get).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(500);
    await service.refresh('p', 't', 'u');
    expect(get).toHaveBeenCalledTimes(3);
  });


  it.each([
    ['ok', response(200, ISSUE, { rateLimitRemaining: '0', retryAfter: '5' })],
    ['unavailable', response(404, {}, { rateLimitRemaining: '0', retryAfter: '5' })],
  ])('remaining 0 on an answer that is %s keeps the result, then stops', async (result, res) => {

    get.mockResolvedValue(res);
    const view = await service.refresh('p', 't', 'u');

    expect(view.results.map((r) => r.result)).toEqual([result, 'not_attempted']);
    expect(view.retryAfterSeconds).toBe(5);
    expect(get).toHaveBeenCalledTimes(1);
  });


  it('shares a budget of 30 seconds between the requests', async () => {

    links = ['1', '2', '3', '4', '5', '6'].map((id) => link(id));
    get.mockImplementation(async (_path, _token, timeoutMs = 0) => {

      vi.advanceTimersByTime(Math.min(9_000, timeoutMs));
      return { type: 'network' };
    });

    const { results } = await service.refresh('p', 't', 'u');

    expect(get.mock.calls.map(([, , timeoutMs]) => timeoutMs)).toEqual([10_000, 10_000, 10_000, 3_000]);
    expect(results.map((r) => r.result)).toEqual(['error', 'error', 'error', 'error', 'not_attempted', 'not_attempted']);
  });


  it('refuses a second refresh of the same user while one runs, also after a failed one', async () => {

    get.mockResolvedValue(response(200, ISSUE));
    const first = service.refresh('p', 't', 'u');

    await expect(service.refresh('p', 't', 'u')).rejects.toMatchObject({ status: 409 });
    await first;

    get.mockRejectedValueOnce(new Error('unexpected'));
    await expect(service.refresh('p', 't', 'u')).rejects.toThrow('unexpected');
    await expect(service.refresh('p', 't', 'u')).resolves.toBeDefined();
  });
});
