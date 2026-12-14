import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { getDiscoveryCandidate } from '@/lib/repo/p157-candidates';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 候选详情：证据来源、来源关系与操作历史全部可追溯。 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const ownerId = await requireOwnerId();
  const { id } = await context.params;
  const detail = await getDiscoveryCandidate(ownerId, id);
  if (!detail) return NextResponse.json({ error: '候选不存在或无权访问' }, { status: 404 });
  return NextResponse.json(detail);
}
