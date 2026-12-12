import 'server-only';
import { and, count, desc, eq, gte, ilike, isNull, lte, or } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db/client';
import {
  dailyEntries, dailyEntryEdits, dailyEntryRelations, habitActivities, userSettings,
  type DailyEntryRow,
} from '@/lib/db/schema';
import { assertIanaTimezone, resolveLocalDate, todayInTimezone } from '@/lib/p13/shared';

/** 记录归属错误只回 404，不泄露他人记录是否存在。 */
export class DailyEntryAccessError extends Error {
  constructor(message = '找不到这条记录') {
    super(message);
    this.name = 'DailyEntryAccessError';
  }
}

/** 保存只需原文；requestKey 由客户端生成保证网络重试幂等。 */
export const createEntrySchema = z.object({
  rawInput: z.string().trim().min(1).max(20000),
  requestKey: z.string().trim().min(8).max(120),
  entryType: z.enum(['', 'idea', 'question', 'experience', 'observation', 'learning', 'writing_progress', 'other']).optional(),
  localDate: z.string().optional(),
  timezone: z.string().optional(),
});

export type CreateEntryInput = z.infer<typeof createEntrySchema>;

/** 读取/确保 owner 时区设置（默认 Asia/Shanghai）。 */
export async function getOwnerTimezone(ownerId: string): Promise<string> {
  const [row] = await db.select({ timezone: userSettings.timezone }).from(userSettings)
    .where(eq(userSettings.ownerId, ownerId)).limit(1);
  return row?.timezone ?? 'Asia/Shanghai';
}

/** 首次保存时 upsert owner 时区设置（浏览器时区作默认值）。 */
async function ensureOwnerTimezone(ownerId: string, timezone: string): Promise<string> {
  const tz = assertIanaTimezone(timezone);
  await db.insert(userSettings).values({ ownerId, timezone: tz })
    .onConflictDoNothing();
  return tz;
}

/**
 * 保存每日一笔：单事务，requestKey 幂等；同时写一条 entry_created 活动。
 * 原文与当前正文都存原始输入；不调任何模型。
 */
export async function createDailyEntry(ownerId: string, raw: unknown): Promise<DailyEntryRow> {
  const parsed = createEntrySchema.safeParse(raw);
  if (!parsed.success) throw new DailyEntryAccessError(parsed.error.issues[0]?.message ?? '输入不合法');
  const input = parsed.data;
  const tz = input.timezone
    ? await ensureOwnerTimezone(ownerId, input.timezone)
    : await getOwnerTimezone(ownerId);
  const { date, backfilled } = resolveLocalDate(input.localDate, tz);

  return db.transaction(async (tx) => {
    // 幂等：同 owner+requestKey 已存在则原样返回，不重复建记录与活动。
    const [existing] = await tx.select().from(dailyEntries)
      .where(and(eq(dailyEntries.ownerId, ownerId), eq(dailyEntries.requestKey, input.requestKey)))
      .limit(1);
    if (existing) return existing;

    const [created] = await tx.insert(dailyEntries).values({
      ownerId,
      requestKey: input.requestKey,
      rawInput: input.rawInput,
      currentText: input.rawInput,
      timezoneLabel: tz,
      localDate: date,
      backfilled,
      entryType: input.entryType ?? '',
    }).returning();
    if (!created) throw new DailyEntryAccessError('保存失败，请重试');

    await tx.insert(habitActivities).values({
      ownerId,
      activityType: 'entry_created',
      entryId: created.id,
      localDate: created.localDate,
      timezoneLabel: created.timezoneLabel,
    }).onConflictDoNothing();

    return created;
  });
}

/** 更新当前正文/类型，写一条编辑历史；不新增 entry_created 活动。 */
export async function updateDailyEntry(
  ownerId: string,
  id: string,
  patch: { currentText?: string; entryType?: string },
): Promise<DailyEntryRow> {
  const [existing] = await db.select().from(dailyEntries)
    .where(and(eq(dailyEntries.id, id), eq(dailyEntries.ownerId, ownerId), isNull(dailyEntries.deletedAt)))
    .limit(1);
  if (!existing) throw new DailyEntryAccessError();

  return db.transaction(async (tx) => {
    if (patch.currentText !== undefined && patch.currentText.trim() !== existing.currentText) {
      await tx.insert(dailyEntryEdits).values({
        ownerId, entryId: id, textSnapshot: existing.currentText,
      });
    }
    const [updated] = await tx.update(dailyEntries).set({
      ...(patch.currentText !== undefined ? { currentText: patch.currentText } : {}),
      ...(patch.entryType !== undefined ? { entryType: patch.entryType } : {}),
      updatedAt: new Date(),
    }).where(and(eq(dailyEntries.id, id), eq(dailyEntries.ownerId, ownerId))).returning();
    if (!updated) throw new DailyEntryAccessError();
    return updated;
  });
}

/** 详情：原文 + 当前正文 + 修改历史 + 关联数，owner 隔离。 */
export async function getDailyEntryDetail(ownerId: string, id: string) {
  const [entry] = await db.select().from(dailyEntries)
    .where(and(eq(dailyEntries.id, id), eq(dailyEntries.ownerId, ownerId), isNull(dailyEntries.deletedAt)))
    .limit(1);
  if (!entry) throw new DailyEntryAccessError();
  const [edits, links] = await Promise.all([
    db.select({
      textSnapshot: dailyEntryEdits.textSnapshot,
      editedAt: dailyEntryEdits.editedAt,
    }).from(dailyEntryEdits)
      .where(and(eq(dailyEntryEdits.ownerId, ownerId), eq(dailyEntryEdits.entryId, id)))
      .orderBy(desc(dailyEntryEdits.editedAt)),
    db.select({
      id: dailyEntryRelations.id,
      targetKind: dailyEntryRelations.targetKind,
      targetId: dailyEntryRelations.targetId,
      relationNote: dailyEntryRelations.relationNote,
    }).from(dailyEntryRelations)
      .where(and(eq(dailyEntryRelations.ownerId, ownerId), eq(dailyEntryRelations.entryId, id))),
  ]);
  return {
    entry,
    edits: edits.map((e) => ({ textSnapshot: e.textSnapshot, editedAt: e.editedAt.toISOString() })),
    relations: links,
  };
}

/** 软删除：关联对象不动，删除后默认列表不再出现。 */
export async function deleteDailyEntry(ownerId: string, id: string): Promise<void> {
  const [updated] = await db.update(dailyEntries).set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(dailyEntries.id, id), eq(dailyEntries.ownerId, ownerId), isNull(dailyEntries.deletedAt)))
    .returning({ id: dailyEntries.id });
  if (!updated) throw new DailyEntryAccessError();
}

export type ListEntriesOptions = {
  limit?: number;
  date?: string;
  entryType?: string;
  search?: string;
  includeDeleted?: boolean;
};

/** 列表：按本地日期倒序；可选按日/类型/全文筛选（全文用 ilike，数据量小时够用）。 */
export async function listDailyEntries(ownerId: string, options: ListEntriesOptions = {}): Promise<DailyEntryRow[]> {
  const limit = Math.max(1, Math.min(200, options.limit ?? 60));
  const conds = [eq(dailyEntries.ownerId, ownerId)];
  if (!options.includeDeleted) conds.push(isNull(dailyEntries.deletedAt));
  if (options.date) conds.push(eq(dailyEntries.localDate, options.date));
  if (options.entryType) conds.push(eq(dailyEntries.entryType, options.entryType));
  if (options.search?.trim()) {
    const like = `%${options.search.trim()}%`;
    conds.push(or(ilike(dailyEntries.rawInput, like), ilike(dailyEntries.currentText, like))!);
  }
  return db.select().from(dailyEntries)
    .where(and(...conds))
    .orderBy(desc(dailyEntries.localDate), desc(dailyEntries.createdAt))
    .limit(limit);
}

/** 日历：返回有记录的本地日期 → 当天条数（一个自然日只点亮一次）。 */
export async function entryCalendar(ownerId: string, from: string, to: string): Promise<Record<string, number>> {
  // date 列可直接与 ISO 字符串比较（Drizzle date 模式接受 'YYYY-MM-DD'）。
  const rows = await db.select({
    localDate: dailyEntries.localDate, n: count(),
  }).from(dailyEntries)
    .where(and(
      eq(dailyEntries.ownerId, ownerId),
      isNull(dailyEntries.deletedAt),
      gte(dailyEntries.localDate, from),
      lte(dailyEntries.localDate, to),
    ))
    .groupBy(dailyEntries.localDate);
  return Object.fromEntries(rows.map((r) => [r.localDate, Number(r.n)]));
}

/** 统计：累计记录数、记录天数、今日是否已记录（今日按 owner 时区）。 */
export async function entryStats(ownerId: string): Promise<{
  totalEntries: number; recordedDays: number; todayRecorded: boolean; today: string;
}> {
  const tz = await getOwnerTimezone(ownerId);
  const today = todayInTimezone(tz);
  const rows = await db.select({
    localDate: dailyEntries.localDate,
  }).from(dailyEntries)
    .where(and(eq(dailyEntries.ownerId, ownerId), isNull(dailyEntries.deletedAt)));
  const days = new Set(rows.map((r) => r.localDate));
  return {
    totalEntries: rows.length,
    recordedDays: days.size,
    todayRecorded: days.has(today),
    today,
  };
}
