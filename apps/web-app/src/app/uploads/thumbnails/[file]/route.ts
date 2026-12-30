import { proxyGet } from '@/lib/portable-proxy';

export const dynamic = 'force-dynamic';


export async function GET(_req: Request, { params }: { params: Promise<{ file: string }> }): Promise<Response> {

  const { file } = await params;

  if (!/^[\w-]+\.(png|jpg|webp)$/.test(file)) return new Response(null, { status: 404 });

  return proxyGet(`/uploads/thumbnails/${file}`);
}
