import { NextResponse, type NextRequest } from 'next/server';
import { getToken } from '@/lib/auth';
import { getArchitectureNodeImpact } from '@/lib/api';


export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';


const ID_PATTERN = /^(?!\.{1,2}$)[^/\\?#]+$/;


export async function GET(
  request: NextRequest,
  context: { params: Promise<{ nodeId: string }> },
) {

  const { nodeId } = await context.params;
  const projectId = request.nextUrl.searchParams.get('projectId');

  if (!projectId) {
    return NextResponse.json({ error: 'projectId required' }, { status: 400 });
  }

  if (!ID_PATTERN.test(projectId) || !ID_PATTERN.test(nodeId)) {
    return NextResponse.json({ error: 'invalid id' }, { status: 400 });
  }

  const token = await getToken();

  if (!token) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    const impact = await getArchitectureNodeImpact(token, projectId, nodeId);
    return NextResponse.json(impact);
  } catch {
    return NextResponse.json({ error: 'impact unavailable' }, { status: 500 });
  }
}
