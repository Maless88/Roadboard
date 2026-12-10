import { getToken } from '@/lib/auth';


const CORE_API = process.env.CORE_API_URL ?? 'http://localhost:3001';

const JSON_HEADERS = { 'Content-Type': 'application/json' };


function unauthorized(): Response {

  return new Response(JSON.stringify({ statusCode: 401, error: 'Unauthorized', message: 'Unauthorized' }), {
    status: 401,
    headers: JSON_HEADERS,
  });
}


// Pass the upstream status and body through unchanged; only content headers are copied.
async function relay(upstream: Response, extra: string[] = []): Promise<Response> {

  const headers = new Headers();

  for (const name of ['content-type', ...extra]) {
    const value = upstream.headers.get(name);

    if (value) headers.set(name, value);
  }

  return new Response(upstream.body, { status: upstream.status, headers });
}


export async function proxyGet(path: string, search = ''): Promise<Response> {

  const token = await getToken();

  if (!token) return unauthorized();

  const upstream = await fetch(`${CORE_API}${path}${search}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
  });

  return relay(upstream, ['content-disposition']);
}


// The file body is forwarded as raw bytes: never parsed or re-encoded here.
export async function proxyFile(path: string, req: Request): Promise<Response> {

  const token = await getToken();

  if (!token) return unauthorized();

  const url = new URL(req.url);
  const teamId = url.searchParams.get('teamId') ?? '';
  const bytes = await req.arrayBuffer();

  const upstream = await fetch(`${CORE_API}${path}?teamId=${encodeURIComponent(teamId)}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' },
    body: bytes,
    cache: 'no-store',
  });

  return relay(upstream);
}
