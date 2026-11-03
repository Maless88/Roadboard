import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { handleToolCall, getToolsForProfile } from './main.js';
import { CoreApiClient } from './clients/core-api.client.js';


const FULL_TOOLS = new Set(getToolsForProfile('full').map((t) => t.name));


function makeClient(): CoreApiClient {

  return {
    updateProject: vi.fn().mockResolvedValue({ id: 'p1', description: 'x' }),
  } as unknown as CoreApiClient;
}


function call(client: CoreApiClient, args: Record<string, unknown>, scopes: string[]) {

  return handleToolCall(client, 'update_project', args, scopes, undefined, FULL_TOOLS);
}


describe('update_project handler', () => {

  let client: CoreApiClient;

  beforeEach(() => {
    client = makeClient();
  });

  it('sends only the provided fields', async () => {

    const result = await call(client, { projectId: 'p1', description: 'x' }, ['project.write']);

    expect(result.isError).toBeUndefined();
    expect(client.updateProject).toHaveBeenCalledTimes(1);
    expect(client.updateProject).toHaveBeenCalledWith('p1', { description: 'x' });
  });

  it('rejects an empty update without calling the client', async () => {

    const result = await call(client, { projectId: 'p1' }, ['project.write']);

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('update_project requires at least one of name, description, status');
    expect(client.updateProject).not.toHaveBeenCalled();
  });

  it('enforces the project.write scope', async () => {

    const denied = await call(client, { projectId: 'p1', name: 'n' }, ['project.read']);

    expect(denied.isError).toBe(true);
    expect(JSON.stringify(denied.content)).toContain('Insufficient scope');

    const admin = await call(client, { projectId: 'p1', name: 'n' }, ['project.admin']);

    expect(admin.isError).toBeUndefined();
  });

  it('is exposed in full and workflow profiles only', () => {

    const has = (p: 'full' | 'workflow' | 'atlas' | 'personal') =>
      getToolsForProfile(p).some((t) => t.name === 'update_project');

    expect([has('full'), has('workflow'), has('atlas'), has('personal')]).toEqual([true, true, false, false]);
  });
});


describe('CoreApiClient.updateProject', () => {

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('issues a PATCH with only the provided fields', async () => {

    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: 'p1' }) });
    vi.stubGlobal('fetch', fetchMock);

    await new CoreApiClient('tok').updateProject('p1', { description: 'x' });

    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];

    expect(url.endsWith('/projects/p1')).toBe(true);
    expect(init.method).toBe('PATCH');
    expect(init.body).toBe('{"description":"x"}');
  });

  it('rejects on a non-OK response', async () => {

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 403 }));

    await expect(new CoreApiClient('tok').updateProject('p1', { name: 'n' }))
      .rejects.toThrow('core-api updateProject failed: 403');
  });
});
