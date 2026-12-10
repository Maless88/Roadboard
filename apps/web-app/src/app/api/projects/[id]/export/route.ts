import { proxyGet } from '@/lib/portable-proxy';

export const dynamic = 'force-dynamic';


export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {

  const { id } = await params;
  const source = new URL(req.url).searchParams;
  const forwarded = new URLSearchParams();

  for (const flag of ['decisions', 'memory', 'completionNotes']) {
    const value = source.get(flag);

    if (value !== null) forwarded.set(flag, value);
  }

  const qs = forwarded.toString();

  return proxyGet(`/projects/${encodeURIComponent(id)}/export`, qs ? `?${qs}` : '');
}
