import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import {
  generateWeeklyReview, listWeeklyReviews, ReviewAccessError,
} from '@/lib/repo/weekly-reviews';
import { getOwnerTimezone } from '@/lib/repo/daily-entries';
import { weekBounds, todayInTimezone } from '@/lib/p13/shared';
import { db } from '@/lib/db/client';
import { habitActivities } from '@/lib/db/schema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 列出历史回顾。 */
export async function GET() {
  const ownerId = await requireOwnerId();
  return NextResponse.json({ reviews: await listWeeklyReviews(ownerId) });
}

/**
 * 生成周回顾（P13.8.4）。
 *
 * 幂等键不再用固定周范围——那会让「同周新增记录后重新生成」永远拿到旧版本。
 * 现在：
 * - 客户端可传 requestKey（网络重试时复用以真正幂等）；
 * - 未传则视为一次新的生成意图，由服务端按来源指纹决定复用还是产生新版本；
 * - force=true 强制忽略指纹、直接产新版本（作者明确要重新生成时用）。
 */
export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  try {
    const tz = await getOwnerTimezone(ownerId);
    const anchor = typeof body.anchorDate === 'string' ? body.anchorDate : todayInTimezone(tz);
    const { weekStart, weekEnd } = weekBounds(anchor);
    const requestKey = typeof body.requestKey === 'string' && body.requestKey.trim().length >= 8
      ? body.requestKey.trim()
      : `p13.8:${tz}:${weekStart}:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
    const result = await generateWeeklyReview(ownerId, weekStart, weekEnd, requestKey, {
      force: body.force === true,
    });

    // 成功生成记一条回顾活动（不替代日常记录目标）；复用旧版本不重复记账。
    if (result.created && !result.insufficient) {
      await db.insert(habitActivities).values({
        ownerId,
        activityType: 'weekly_review_completed',
        targetKind: 'weekly_review',
        targetId: result.review.id,
        localDate: anchor,
        timezoneLabel: tz,
      }).onConflictDoNothing();
    }
    return NextResponse.json(result, { status: result.created ? 201 : 200 });
  } catch (error) {
    if (error instanceof ReviewAccessError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
