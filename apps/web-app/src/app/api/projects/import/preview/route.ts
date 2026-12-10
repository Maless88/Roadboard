import { proxyFile } from '@/lib/portable-proxy';

export const dynamic = 'force-dynamic';


export async function POST(req: Request): Promise<Response> {

  return proxyFile('/projects/import/preview', req);
}
