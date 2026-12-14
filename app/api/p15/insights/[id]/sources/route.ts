import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { getInsightSources } from '@/lib/p15/evidence';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 查看单条洞察的来源（§24.6）：逐条标注入库时来源与当前状态。 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const ownerId = await requireOwnerId();
  const { id } = await context.params;
  const result = await getInsightSources(ownerId, id);
  if (!result.insight) return NextResponse.json({ error: '洞察不存在或无权访问' }, { status: 404 });
  return NextResponse.json(result);
}
