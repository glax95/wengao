import 'server-only';
import { and, countDistinct, eq, isNull } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { dailyEntries, dailyEntryRelations, habitActivities } from '@/lib/db/schema';
import { getOwnerTimezone } from './daily-entries';
import { recentLocalDates, todayInTimezone } from '@/lib/p13/shared';

/**
 * P13.2 习惯统计：全部来自真实数据，无断签/惩罚/排行榜。
 * 记录日（entry_created DISTINCT local_date）与写作推进日（writing_progress DISTINCT local_date）分开。
 */
export async function habitStats(ownerId: string) {
  const tz = await getOwnerTimezone(ownerId);
  const [dayRows, activityRows] = await Promise.all([
    db.select({
      localDate: habitActivities.localDate,
      activityType: habitActivities.activityType,
    }).from(habitActivities).where(eq(habitActivities.ownerId, ownerId)),
    db.select({ activityType: habitActivities.activityType, n: countDistinct(habitActivities.localDate) })
      .from(habitActivities).where(eq(habitActivities.ownerId, ownerId))
      .groupBy(habitActivities.activityType),
  ]);

  const recordDays = new Set<string>();
  const writingDays = new Set<string>();
  const perDay: Record<string, { entries: number; writing: number }> = {};
  for (const row of dayRows) {
    const slot = perDay[row.localDate] ?? { entries: 0, writing: 0 };
    perDay[row.localDate] = slot;
    if (row.activityType === 'entry_created') {
      recordDays.add(row.localDate);
      slot.entries += 1;
    } else if (row.activityType === 'writing_progress') {
      writingDays.add(row.localDate);
      slot.writing += 1;
    }
  }

  const last7 = recentLocalDates(7, tz);
  const last30 = recentLocalDates(30, tz);
  const countIn = (dates: string[], set: Set<string>) => dates.filter((d) => set.has(d)).length;

  return {
    timezone: tz,
    totalEntries: dayRows.filter((r) => r.activityType === 'entry_created').length,
    recordedDays: recordDays.size,
    writingDays: writingDays.size,
    last7RecordDays: countIn(last7, recordDays),
    last30RecordDays: countIn(last30, recordDays),
    last7WritingDays: countIn(last7, writingDays),
    distribution: last30.map((d) => ({ date: d, ...(perDay[d] ?? { entries: 0, writing: 0 }) })),
    byType: Object.fromEntries(activityRows.map((r) => [r.activityType, Number(r.n)])),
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
 * 同一任务同一天只记一次（按 target_id + local_date 去重），避免编辑多次刷天数。
 */
export async function recordWritingProgress(
  ownerId: string,
  writingTaskId: string,
  localDate: string,
  timezoneLabel: string,
): Promise<boolean> {
  const existing = await db.select({ id: habitActivities.id }).from(habitActivities)
    .where(and(
      eq(habitActivities.ownerId, ownerId),
      eq(habitActivities.activityType, 'writing_progress'),
      eq(habitActivities.targetId, writingTaskId),
      eq(habitActivities.localDate, localDate),
    )).limit(1);
  if (existing.length > 0) return false;

  const [created] = await db.insert(habitActivities).values({
    ownerId,
    activityType: 'writing_progress',
    targetKind: 'writing_task',
    targetId: writingTaskId,
    localDate,
    timezoneLabel,
  }).returning({ id: habitActivities.id });
  return Boolean(created);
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
