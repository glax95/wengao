import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { getWeeklyReviewDetail, ReviewAccessError } from '@/lib/repo/weekly-reviews';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

/**
 * 读取某份回顾的完整内容（P13.8.4）：要点、来源可用性、已保存选题、同周全部版本。
 * 来源被软删除时不伪造内容，如实返回 status='deleted'。
 */
export async function GET(_request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  try {
    return NextResponse.json(await getWeeklyReviewDetail(ownerId, id));
  } catch (error) {
    if (error instanceof ReviewAccessError) return NextResponse.json({ error: error.message }, { status: 404 });
    throw error;
  }
}
