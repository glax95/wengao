import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { saveReviewHighlightAsTopic, ReviewAccessError } from '@/lib/repo/weekly-reviews';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

/**
 * 作者主动确认才把潜在选题保存到 P12（P13.8.5 幂等）。
 *
 * - 同一 highlight 重复点击/刷新/并发 → 返回同一个 topicId，reused=true；
 * - 可传 highlightKey 指定稳定键；不传则按内容哈希生成；
 * - 可传 mergeIntoTopicId 合并到作者已有选题，此时只建关联不新建 Topic。
 */
export async function POST(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  const raw: unknown = await request.json().catch(() => null);
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};

  const index = Number(body.highlightIndex ?? -1);
  if (!Number.isInteger(index) || index < 0) {
    return NextResponse.json({ error: '要点序号不合法' }, { status: 400 });
  }

  try {
    const result = await saveReviewHighlightAsTopic(ownerId, id, index, {
      ...(typeof body.highlightKey === 'string' && body.highlightKey.trim()
        ? { highlightKey: body.highlightKey.trim() } : {}),
      ...(typeof body.mergeIntoTopicId === 'string' && body.mergeIntoTopicId.trim()
        ? { mergeIntoTopicId: body.mergeIntoTopicId.trim() } : {}),
    });
    // 复用既有关系返回 200，新建返回 201，前端据此区分「已保存」与「刚保存」。
    return NextResponse.json(result, { status: result.reused ? 200 : 201 });
  } catch (error) {
    if (error instanceof ReviewAccessError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
