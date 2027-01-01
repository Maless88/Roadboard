import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { getArchitectureNodeImpact } from '@/lib/api';
import { getToken } from '@/lib/auth';


vi.mock('@/lib/auth', () => ({ getToken: vi.fn() }));
vi.mock('@/lib/api', () => ({ getArchitectureNodeImpact: vi.fn() }));


import { GET } from './route';


function get(query = '?projectId=p1', nodeId = 'n1'): Promise<Response> {

  return GET(new NextRequest(`http://web/impact${query}`), { params: Promise.resolve({ nodeId }) });
}


describe('GET /api/codeflow/nodes/[nodeId]/impact', () => {

  beforeEach(() => {

    vi.resetAllMocks();
    vi.mocked(getToken).mockResolvedValue('token');
  });

  it('passes the core-api payload through', async () => {

    const payload = {
      triggerNode: { id: 'n1', type: 'app', name: 'web', path: null },
      direct: [],
      indirect: [],
      remote: [],
    };
    vi.mocked(getArchitectureNodeImpact).mockResolvedValue(payload);

    const res = await get();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(payload);
    expect(getArchitectureNodeImpact).toHaveBeenCalledWith('token', 'p1', 'n1');
  });

  it.each([
    'Failed to fetch node impact: 502',
    'Failed to fetch node impact: 404 ArchitectureNode n1 not found',
  ])('returns 500 with a fixed error body when core-api fails with "%s"', async (message) => {

    vi.mocked(getArchitectureNodeImpact).mockRejectedValue(new Error(message));

    const res = await get();

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'impact unavailable' });
  });

  it('returns 400 without projectId', async () => {

    expect((await get('')).status).toBe(400);
  });

  it.each(['..', 'a/b', 'a?b'])('returns 400 for the invalid id %s', async (id) => {

    expect((await get(`?projectId=${encodeURIComponent(id)}`)).status).toBe(400);
    expect((await get('?projectId=p1', id)).status).toBe(400);
    expect(getArchitectureNodeImpact).not.toHaveBeenCalled();
  });

  it.each(['3f2b8c1e-9a4d-4e6f-8b2a-1c5d7e9f0a3b', 'my.project-1'])('accepts the id %s', async (id) => {

    vi.mocked(getArchitectureNodeImpact).mockResolvedValue({
      triggerNode: { id, type: 'app', name: 'web', path: null },
      direct: [],
      indirect: [],
      remote: [],
    });

    expect((await get(`?projectId=${encodeURIComponent(id)}`, id)).status).toBe(200);
    expect(getArchitectureNodeImpact).toHaveBeenCalledWith('token', id, id);
  });

  it('returns 401 without a token', async () => {

    vi.mocked(getToken).mockResolvedValue(null);

    expect((await get()).status).toBe(401);
  });
});
