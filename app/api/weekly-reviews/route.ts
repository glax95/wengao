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

/** 生成本周回顾：幂等键由周起止+版本意图组成，重复点击不重复生成。 */
export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  try {
    const tz = await getOwnerTimezone(ownerId);
    const anchor = typeof body.anchorDate === 'string' ? body.anchorDate : todayInTimezone(tz);
    const { weekStart, weekEnd } = weekBounds(anchor);
    const requestKey = `p13.4:${tz}:${weekStart}-${weekEnd}`;
    const result = await generateWeeklyReview(ownerId, weekStart, weekEnd, requestKey);

    // 成功生成记一条回顾活动（不替代日常记录目标）。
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
