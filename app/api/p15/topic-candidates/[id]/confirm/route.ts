import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { confirmTopicCandidate, rejectTopicCandidate } from '@/lib/p15/topic-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 作者确认候选 → 调用 P12 createTopic，幂等。 */
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  const ownerId = await requireOwnerId();
  const { id } = await context.params;
  const result = await confirmTopicCandidate(ownerId, id);
  if (!result.topicId) return NextResponse.json({ error: result.reason }, { status: 400 });
  return NextResponse.json(result, { status: result.created ? 201 : 200 });
}

/** 作者拒绝候选：不建 Topic。 */
export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  const ownerId = await requireOwnerId();
  const { id } = await context.params;
  const row = await rejectTopicCandidate(ownerId, id);
  if (!row) return NextResponse.json({ error: '候选不存在或已处理' }, { status: 404 });
  return NextResponse.json({ candidate: row });
}
