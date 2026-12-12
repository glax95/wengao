import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import {
  DiscoveryAccessError, feedbackRecommendation, saveRecommendationAsTopic,
} from '@/lib/repo/topic-discovery';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

/** 只有作者点保存，候选才进入正式选题库；重复保存与无来源候选一律拒绝。 */
export async function POST(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  const raw: unknown = await request.json().catch(() => null);
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  try {
    if (body.action === 'ignore' || body.action === 'restore') {
      await feedbackRecommendation(
        ownerId, id,
        body.action === 'ignore' ? 'ignored' : 'suggested',
        typeof body.feedback === 'string' ? body.feedback : '',
      );
      return NextResponse.json({ ok: true });
    }
    const saved = await saveRecommendationAsTopic(ownerId, id);
    return NextResponse.json(saved, { status: 201 });
  } catch (error) {
    if (error instanceof DiscoveryAccessError) return NextResponse.json({ error: error.message }, { status: 404 });
    const message = error instanceof Error ? error.message : '处理推荐失败';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
