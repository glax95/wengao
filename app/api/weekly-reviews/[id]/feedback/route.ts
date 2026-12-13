import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerId } from '@/lib/auth/session';
import { addReviewFeedback, ReviewAccessError } from '@/lib/repo/weekly-reviews';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

const bodySchema = z.object({
  highlightKey: z.string().trim().min(1).max(120),
  verdict: z.enum(['helpful', 'inaccurate']),
  note: z.string().max(500).optional(),
});

/**
 * 作者对回顾要点的反馈（P13.8.4 §5.2.10）：有帮助 / 不准确 + 可选说明。
 * 反馈只记录在回顾自身的 feedback 里，绝不改写原始记录与已生成内容。
 */
export async function POST(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  const raw: unknown = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: '反馈参数不合法' }, { status: 400 });
  }
  try {
    const feedback = await addReviewFeedback(
      ownerId, id, parsed.data.highlightKey, parsed.data.verdict, parsed.data.note ?? '',
    );
    return NextResponse.json({ ok: true, feedback });
  } catch (error) {
    if (error instanceof ReviewAccessError) return NextResponse.json({ error: error.message }, { status: 404 });
    throw error;
  }
}
