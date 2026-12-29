import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getToken } from '@/lib/auth';


vi.hoisted(() => {
  process.env.CORE_API_URL = 'http://core-api:3001';
});

vi.mock('@/lib/auth', () => ({ getToken: vi.fn() }));


import { GET } from './route';


const fetchMock = vi.fn();


function get(file: string): Promise<Response> {

  return GET(new Request('http://web/uploads/thumbnails/x'), { params: Promise.resolve({ file }) });
}


describe('GET /uploads/thumbnails/[file]', () => {

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(getToken).mockResolvedValue('token');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });


  it('relays the image from core-api', async () => {

    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    fetchMock.mockResolvedValue(new Response(bytes, { status: 200, headers: { 'content-type': 'image/png' } }));

    const res = await get('proj-x-auto_1.png');

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    expect(fetchMock).toHaveBeenCalledWith('http://core-api:3001/uploads/thumbnails/proj-x-auto_1.png', expect.anything());
  });


  it('returns 401 without a session token', async () => {

    vi.mocked(getToken).mockResolvedValue(null);

    const res = await get('a.png');

    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });


  it.each(['..', '.', '../x'])('returns 404 for %s', async (file) => {

    const res = await get(file);

    expect(res.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
