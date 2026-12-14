import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerId } from '@/lib/auth/session';
import { ReviewAccessError, setInsightFeedback, listInsightFeedback } from '@/lib/repo/thought-reviews';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z.object({
  verdict: z.enum(['unseen', 'accepted', 'partial', 'corrected', 'rejected']),
  note: z.string().max(1000).optional(),
});

/** 读取作者对某条洞察的反馈历史。 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const ownerId = await requireOwnerId();
  const { id } = await context.params;
  return NextResponse.json({ events: await listInsightFeedback(ownerId, id) });
}

/** 认可/部分认可/纠正/拒绝单条洞察；原记录不动，反馈 append-only。 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const ownerId = await requireOwnerId();
  const { id } = await context.params;
  const raw: unknown = await request.json().catch(() => null);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: '反馈不合法' }, { status: 400 });
  try {
    const result = await setInsightFeedback({
      ownerId,
      insightId: id,
      verdict: parsed.data.verdict,
      ...(parsed.data.note ? { note: parsed.data.note } : {}),
    });
    if (!result) return NextResponse.json({ error: '洞察不存在或无权访问' }, { status: 404 });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ReviewAccessError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
