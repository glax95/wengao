import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { setDimensionHidden, visibleDimensions } from '@/lib/repo/growth-reports';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 隐藏/恢复某个成长维度：只改展示开关，不改报告内容和原始数据。 */
export async function POST(request: Request, context: { params: Promise<{ id: string; key: string }> }) {
  const ownerId = await requireOwnerId();
  const { id, key } = await context.params;
  const raw: unknown = await request.json().catch(() => null);
  const hidden = Boolean(raw && typeof raw === 'object' && (raw as Record<string, unknown>).hidden === true);
  const report = await setDimensionHidden(ownerId, id, key, hidden);
  if (!report) return NextResponse.json({ error: '报告不存在或无权访问' }, { status: 404 });
  return NextResponse.json({
    hiddenDimensions: report.hiddenDimensions,
    dimensions: visibleDimensions(report),
  });
}
