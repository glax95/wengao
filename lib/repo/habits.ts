import 'server-only';
import { and, eq, gte, isNull, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { dailyEntries, dailyEntryRelations, habitActivities } from '@/lib/db/schema';
import { getOwnerTimezone } from './daily-entries';
import { recentLocalDates, todayInTimezone } from '@/lib/p13/shared';

/**
 * P13.2 习惯统计：全部来自真实数据，无断签/惩罚/排行榜。
 * 记录日（entry_created DISTINCT local_date）与写作推进日（writing_progress DISTINCT local_date）分开。
 *
 * P13.8.8：聚合全部下推到 PostgreSQL，不再把全表行拉到 Node 里循环。
 * 只查数据库算好的计数与按日分组，10,000 条记录下也只传回 30 行分布数据。
 */
export async function habitStats(ownerId: string) {
  const tz = await getOwnerTimezone(ownerId);
  const last7 = recentLocalDates(7, tz);
  const last30 = recentLocalDates(30, tz);
  const windowStart = last30[0] ?? last7[0] ?? todayInTimezone(tz);

  const [totals, perDayRows] = await Promise.all([
    // 总量与去重天数一次算完：count(*) + count(DISTINCT local_date) 分组按活动类型。
    db.select({
      activityType: habitActivities.activityType,
      total: sql<number>`count(*)::int`,
      days: sql<number>`count(distinct ${habitActivities.localDate})::int`,
    }).from(habitActivities)
      .where(eq(habitActivities.ownerId, ownerId))
      .groupBy(habitActivities.activityType),
    // 最近 30 天按日分组，供分布图使用；范围外不取。
    db.select({
      localDate: habitActivities.localDate,
      activityType: habitActivities.activityType,
      n: sql<number>`count(*)::int`,
    }).from(habitActivities)
      .where(and(
        eq(habitActivities.ownerId, ownerId),
        gte(habitActivities.localDate, windowStart),
      ))
      .groupBy(habitActivities.localDate, habitActivities.activityType),
  ]);

  const byType = Object.fromEntries(totals.map((r) => [r.activityType, r.days]));
  const perDay: Record<string, { entries: number; writing: number }> = {};
  for (const row of perDayRows) {
    const slot = perDay[row.localDate] ?? { entries: 0, writing: 0 };
    perDay[row.localDate] = slot;
    if (row.activityType === 'entry_created') slot.entries = row.n;
    else if (row.activityType === 'writing_progress') slot.writing = row.n;
  }

  const countIn = (dates: string[], key: 'entries' | 'writing') =>
    dates.filter((d) => (perDay[d]?.[key] ?? 0) > 0).length;

  const entryTotals = totals.find((r) => r.activityType === 'entry_created');
  const writingTotals = totals.find((r) => r.activityType === 'writing_progress');

  return {
    timezone: tz,
    totalEntries: entryTotals?.total ?? 0,
    recordedDays: entryTotals?.days ?? 0,
    writingDays: writingTotals?.days ?? 0,
    last7RecordDays: countIn(last7, 'entries'),
    last30RecordDays: countIn(last30, 'entries'),
    last7WritingDays: countIn(last7, 'writing'),
    distribution: last30.map((d) => ({ date: d, ...(perDay[d] ?? { entries: 0, writing: 0 }) })),
    byType,
  };
}

/** 真实关联指标：记录发展出的选题数、支持的作品数（不重复计数）。 */
export async function derivationStats(ownerId: string) {
  const [topicRows, taskRows] = await Promise.all([
    db.select({ targetId: dailyEntryRelations.targetId })
      .from(dailyEntryRelations)
      .where(and(eq(dailyEntryRelations.ownerId, ownerId), eq(dailyEntryRelations.targetKind, 'topic')))
      .groupBy(dailyEntryRelations.targetId),
    db.select({ targetId: dailyEntryRelations.targetId })
      .from(dailyEntryRelations)
      .where(and(eq(dailyEntryRelations.ownerId, ownerId), eq(dailyEntryRelations.targetKind, 'writing_task')))
      .groupBy(dailyEntryRelations.targetId),
  ]);
  return {
    topicsFromEntries: topicRows.length,
    worksSupportedByEntries: taskRows.length,
  };
}

/**
 * 记录一次真实写作进展：只有调用方确认正文已成功变更才调用。
 *
 * P13.8.3 并发纪律：
 * - 唯一性由数据库部分唯一索引
 *   `(owner_id, activity_type, target_id, local_date) WHERE activity_type='writing_progress'`
 *   保证，不再依赖「先 SELECT 再 INSERT」（并发下会重复）。
 * - 用原子 INSERT ... ON CONFLICT DO NOTHING，靠约束去重，不做应用层判断。
 * - 返回值：true = 本次真实新建（该任务当天第一笔进展）；false = 当天已有，被去重。
 */
export async function recordWritingProgress(
  ownerId: string,
  writingTaskId: string,
  localDate: string,
  timezoneLabel: string,
): Promise<boolean> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(writingTaskId)) return false;
  const inserted = await db.insert(habitActivities).values({
    ownerId,
    activityType: 'writing_progress',
    targetKind: 'writing_task',
    targetId: writingTaskId,
    localDate,
    timezoneLabel,
  }).onConflictDoNothing().returning({ id: habitActivities.id });
  return inserted.length > 0;
}

/** 首页「今天是否已经留下一笔」——温和提示用，非权限。 */
export async function todayEntryStatus(ownerId: string) {
  const tz = await getOwnerTimezone(ownerId);
  const today = todayInTimezone(tz);
  const rows = await db.select({ id: dailyEntries.id }).from(dailyEntries)
    .where(and(eq(dailyEntries.ownerId, ownerId), eq(dailyEntries.localDate, today), isNull(dailyEntries.deletedAt)))
    .limit(1);
  return { date: today, recorded: rows.length > 0 };
}
