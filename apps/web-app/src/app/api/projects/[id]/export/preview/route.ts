import { proxyGet } from '@/lib/portable-proxy';

export const dynamic = 'force-dynamic';


export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {

  const { id } = await params;

  return proxyGet(`/projects/${encodeURIComponent(id)}/export/preview`);
}
