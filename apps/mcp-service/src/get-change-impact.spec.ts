import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { handleToolCall, getToolsForProfile } from './main.js';
import { CoreApiClient } from './clients/core-api.client.js';


const FULL_TOOLS = new Set(getToolsForProfile('full').map((t) => t.name));

const DIRECT = [{ id: 'n1', type: 'package', name: 'a', path: 'packages/a' }];
const INDIRECT = [{ id: 'n2', type: 'app', name: 'b', path: 'apps/b' }];
const REMOTE = [{ id: 'n3', type: 'app', name: 'c', path: 'apps/c' }];


function makeClient(): CoreApiClient {

  return {
    getChangeImpact: vi.fn().mockResolvedValue({
      triggerNode: { id: 'n0' },
      direct: DIRECT,
      indirect: INDIRECT,
      remote: REMOTE,
      extra: true,
    }),
  } as unknown as CoreApiClient;
}


function call(client: CoreApiClient, args: Record<string, unknown>, scopes: string[] = ['codeflow.read']) {

  return handleToolCall(client, 'get_change_impact', { projectId: 'p1', nodeId: 'n0', ...args }, scopes, undefined, FULL_TOOLS);
}


describe('get_change_impact handler', () => {

  let client: CoreApiClient;

  beforeEach(() => {
    client = makeClient();
  });

  it.each([
    [1, { direct: DIRECT }],
    [2, { direct: DIRECT, indirect: INDIRECT }],
    [3, { direct: DIRECT, indirect: INDIRECT, remote: REMOTE }],
    [10, { direct: DIRECT, indirect: INDIRECT, remote: REMOTE }],
    [undefined, { direct: DIRECT, indirect: INDIRECT, remote: REMOTE }],
    [null, { direct: DIRECT, indirect: INDIRECT, remote: REMOTE }],
  ])('returns only the levels within depth %s', async (depth, expected) => {

    const result = await call(client, { depth });

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toStrictEqual(expected);
    expect(client.getChangeImpact).toHaveBeenCalledWith('p1', 'n0');
  });

  it.each([0, -1, 1.5, '2', true, NaN])('rejects depth %s without calling the client', async (depth) => {

    const result = await call(client, { depth });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('depth must be an integer greater than or equal to 1');
    expect(client.getChangeImpact).not.toHaveBeenCalled();
  });

  it('enforces the codeflow.read scope', async () => {

    const denied = await call(client, {}, ['project.read']);

    expect(denied.isError).toBe(true);
    expect(denied.content[0].text).toContain('Insufficient scope');
    expect(client.getChangeImpact).not.toHaveBeenCalled();

    const allowed = await call(client, {}, ['codeflow.read']);

    expect(allowed.isError).toBeUndefined();
  });

  it('is exposed in full and atlas profiles only', () => {

    const has = (p: 'full' | 'workflow' | 'atlas' | 'personal') =>
      getToolsForProfile(p).some((t) => t.name === 'get_change_impact');

    expect([has('full'), has('workflow'), has('atlas'), has('personal')]).toEqual([true, false, true, false]);
  });
});


describe('CoreApiClient.getChangeImpact', () => {

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('issues one GET with encoded ids and the token', async () => {

    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ direct: [] }) });
    vi.stubGlobal('fetch', fetchMock);

    await new CoreApiClient('tok').getChangeImpact('p/1', 'a/b?c#d');

    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];

    expect(url.endsWith('/projects/p%2F1/codeflow/graph/nodes/a%2Fb%3Fc%23d/impact')).toBe(true);
    expect(init.method).toBeUndefined();
    expect(JSON.stringify(init.headers)).toContain('tok');
  });

  it.each([
    [404, 'core-api getChangeImpact failed: 404 (node not found)'],
    [403, 'core-api getChangeImpact failed: 403 (access to this project denied)'],
    [500, 'core-api getChangeImpact failed: 500'],
  ])('rejects on status %s', async (status, message) => {

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status }));

    await expect(new CoreApiClient('tok').getChangeImpact('p1', 'n1'))
      .rejects.toThrow(new Error(message));
  });
});


describe('get_change_impact with CoreApiClient', () => {

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns the same error for any node that core-api does not find', async () => {

    const texts: string[] = [];

    for (const nodeId of ['node-alpha-7f3a', 'node-beta-9c1e']) {
      const body = { statusCode: 404, message: `ArchitectureNode ${nodeId} not found` };
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
        json: async () => body,
        text: async () => JSON.stringify(body),
      }));

      const result = await call(new CoreApiClient('tok'), { nodeId });
      const text = result.content[0].text;

      expect(result.isError).toBe(true);
      expect(text).not.toContain(body.message);
      expect(text).not.toContain(nodeId);
      texts.push(text);
    }

    expect(texts[0]).toBe(texts[1]);
  });

  it('returns three empty lists for a node nobody depends on', async () => {

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ triggerNode: { id: 'n0' }, direct: [], indirect: [], remote: [] }),
    }));

    const result = await call(new CoreApiClient('tok'), {});

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toStrictEqual({ direct: [], indirect: [], remote: [] });
  });
});
