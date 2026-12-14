import 'server-only';
import { and, count, desc, eq, gte, ilike, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db/client';
import {
  dailyEntries, dailyEntryEdits, dailyEntryRelations, habitActivities, userSettings,
  type DailyEntryRow,
} from '@/lib/db/schema';
import { ENTRY_TYPES, resolveLocalDate, todayInTimezone } from '@/lib/p13/shared';
import { payloadHashOf } from '@/lib/p13/idempotency';
import { sourceFingerprint, sourcePreview, tryMarkSourceChanged } from '@/lib/p157/sources';
import { isUuid } from './daily-entry-relations';
import { getTimezoneSetting, setOwnerTimezone } from './user-settings';

/** 记录归属错误只回 404，不泄露他人记录是否存在。 */
export class DailyEntryAccessError extends Error {
  constructor(message = '找不到这条记录') {
    super(message);
    this.name = 'DailyEntryAccessError';
  }
}

/**
 * P13.8.2 幂等冲突：同一个 requestKey 被用于提交不同内容。
 * 这是客户端错误（400/409），不是 404——必须让调用方明确知道「不能宣称保存成功」。
 */
export class EntryIdempotencyConflictError extends Error {
  readonly existingId: string;
  constructor(existingId: string) {
    super('这个请求标识已被用于另一份内容，请用新的请求标识重新保存');
    this.name = 'EntryIdempotencyConflictError';
    this.existingId = existingId;
  }
}

/** P13.8.2 版本冲突：编辑时提交的 entryVersion 已过期。 */
export class EntryVersionConflictError extends Error {
  constructor() {
    super('这条记录已被别处修改，请刷新后再保存');
    this.name = 'EntryVersionConflictError';
  }
}

/**
 * P13.8.6 §7.3 统一的「活跃记录」校验路径。
 *
 * 所有读取或修改记录内容的接口（教练整理、类型确认、关系新增、编辑、导出…）
 * 都必须先过这里，而不是各自散落地写 deletedAt 判断。
 * 校验三条：属于当前 owner、`deleted_at IS NULL`、ID 格式合法。
 * 不满足一律抛 DailyEntryAccessError（对外 404，不泄露他人记录是否存在）。
 */
export async function requireActiveEntry(ownerId: string, entryId: string): Promise<DailyEntryRow> {
  if (!isUuid(entryId)) throw new DailyEntryAccessError();
  const [entry] = await db.select().from(dailyEntries)
    .where(and(
      eq(dailyEntries.id, entryId),
      eq(dailyEntries.ownerId, ownerId),
      isNull(dailyEntries.deletedAt),
    ))
    .limit(1);
  if (!entry) throw new DailyEntryAccessError();
  return entry;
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

/**
 * 首次保存时用浏览器时区初始化 owner 时区；已有设置绝不覆盖（P13.8.1 §2.2.2）。
 * 非法时区不阻断记录：记录本身比时区偏好重要，回退到现有设置。
 */
async function ensureOwnerTimezone(ownerId: string, timezone: string): Promise<string> {
  const current = await getTimezoneSetting(ownerId);
  if (current.source === 'owner') return current.timezone;
  try {
    const saved = await setOwnerTimezone(ownerId, timezone);
    return saved.timezone;
  } catch {
    return current.timezone;
  }
}

/** 保存结果：用 outcome 明确区分「新建」「幂等命中」两种情况，便于客户端如实反馈。 */
export type CreateEntryResult = {
  entry: DailyEntryRow;
  outcome: 'created' | 'idempotent_replay';
};

/**
 * 保存每日一笔：单事务；requestKey + 内容 Hash 双重幂等（P13.8.2）。
 *
 * 语义：
 * - 同 owner + 同 requestKey + 同 payloadHash → 返回首次结果，不重复建记录与活动；
 * - 同 owner + 同 requestKey + 不同 payloadHash → 抛 EntryIdempotencyConflictError（409），
 *   绝不返回旧记录冒充新内容保存成功；
 * - 不同 requestKey → 走新建。
 *
 * 「保存成功」以事务提交为准：插入失败整体回滚，不会留下半条记录。
 */
export async function createDailyEntry(ownerId: string, raw: unknown): Promise<CreateEntryResult> {
  const parsed = createEntrySchema.safeParse(raw);
  if (!parsed.success) throw new DailyEntryAccessError(parsed.error.issues[0]?.message ?? '输入不合法');
  const input = parsed.data;
  const tz = input.timezone
    ? await ensureOwnerTimezone(ownerId, input.timezone)
    : await getOwnerTimezone(ownerId);
  // 日期解析失败（未来日期 / 不存在的日期 / 格式错）属于客户端输入错误，统一转成 400。
  let date: string;
  let backfilled: boolean;
  try {
    const resolved = resolveLocalDate(input.localDate, tz);
    date = resolved.date;
    backfilled = resolved.backfilled;
  } catch (error) {
    throw new DailyEntryAccessError(error instanceof Error ? error.message : '记录日期不合法');
  }
  const entryType = input.entryType ?? '';
  const payloadHash = payloadHashOf({ rawInput: input.rawInput, entryType, localDate: date });

  const result = await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(dailyEntries)
      .where(and(eq(dailyEntries.ownerId, ownerId), eq(dailyEntries.requestKey, input.requestKey)))
      .limit(1);
    if (existing) {
      // 同键同内容：网络重试的老请求，返回首次结果即可。
      // 历史行 payload_hash 已在迁移中按原始输入回填，因此老记录也能正确判定。
      if (existing.payloadHash === payloadHash) {
        return { entry: existing, outcome: 'idempotent_replay' as const };
      }
      // 同键不同内容：必须明确报冲突，不能让用户以为新内容已保存。
      throw new EntryIdempotencyConflictError(existing.id);
    }

    const [created] = await tx.insert(dailyEntries).values({
      ownerId,
      requestKey: input.requestKey,
      rawInput: input.rawInput,
      currentText: input.rawInput,
      payloadHash,
      entryVersion: 1,
      timezoneLabel: tz,
      localDate: date,
      backfilled,
      entryType,
    }).returning();
    if (!created) throw new DailyEntryAccessError('保存失败，请重试');

    await tx.insert(habitActivities).values({
      ownerId,
      activityType: 'entry_created',
      entryId: created.id,
      localDate: created.localDate,
      timezoneLabel: created.timezoneLabel,
    }).onConflictDoNothing();

    return { entry: created, outcome: 'created' as const };
  });
  if (result.outcome === 'created') {
    await tryMarkSourceChanged({
      ownerId,
      sourceType: 'daily_entry',
      sourceId: result.entry.id,
      fingerprint: sourceFingerprint(sourcePreview(result.entry.rawInput)),
    });
  }
  return result;
}

/**
 * 更新当前正文/类型，写一条编辑历史；不新增 entry_created 活动。
 *
 * P13.8.2 乐观并发：期望版本号（expectedVersion）与实际不符时抛 EntryVersionConflictError，
 * 防止旧页面覆盖新页面。不传 expectedVersion 表示调用方明确接受「最新覆盖」语义
 * （仅用于内部无并发风险的路径，界面必须传）。
 */
export async function updateDailyEntry(
  ownerId: string,
  id: string,
  patch: { currentText?: string; entryType?: string; expectedVersion?: number },
): Promise<DailyEntryRow> {
  if (!isUuid(id)) throw new DailyEntryAccessError();
  // P13.8.10：类型必须属于服务端枚举，不接受任意字符串（否则会被 DB check 打成 500）。
  if (patch.entryType !== undefined && !(ENTRY_TYPES as readonly string[]).includes(patch.entryType) && patch.entryType !== '') {
    throw new DailyEntryAccessError('记录类型不合法');
  }
  if (patch.currentText !== undefined) {
    const text = patch.currentText.trim();
    if (text.length === 0) throw new DailyEntryAccessError('正文不能为空');
    if (patch.currentText.length > 20000) throw new DailyEntryAccessError('正文超过 20000 字上限');
  }
  const [existing] = await db.select().from(dailyEntries)
    .where(and(eq(dailyEntries.id, id), eq(dailyEntries.ownerId, ownerId), isNull(dailyEntries.deletedAt)))
    .limit(1);
  if (!existing) throw new DailyEntryAccessError();
  if (patch.expectedVersion !== undefined && patch.expectedVersion !== existing.entryVersion) {
    throw new EntryVersionConflictError();
  }

  const updated = await db.transaction(async (tx) => {
    if (patch.currentText !== undefined && patch.currentText.trim() !== existing.currentText) {
      await tx.insert(dailyEntryEdits).values({
        ownerId, entryId: id, textSnapshot: existing.currentText,
      });
    }
    const nextVersion = existing.entryVersion + 1;
    // 条件更新：只有版本仍是读到的那个才写，杜绝读后写窗口内的并发覆盖。
    const [updated] = await tx.update(dailyEntries).set({
      ...(patch.currentText !== undefined ? { currentText: patch.currentText } : {}),
      ...(patch.entryType !== undefined ? { entryType: patch.entryType } : {}),
      entryVersion: nextVersion,
      updatedAt: new Date(),
    }).where(and(
      eq(dailyEntries.id, id),
      eq(dailyEntries.ownerId, ownerId),
      eq(dailyEntries.entryVersion, existing.entryVersion),
    )).returning();
    if (!updated) throw new EntryVersionConflictError();
    return updated;
  });
  await tryMarkSourceChanged({
    ownerId,
    sourceType: 'daily_entry',
    sourceId: updated.id,
    fingerprint: sourceFingerprint(sourcePreview(updated.currentText || updated.rawInput)),
  });
  return updated;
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
  /** P13.8.7 按月份浏览 YYYY-MM */
  month?: string;
  /**
   * P13.8.7 分页：offset 游标。
   * 不用 (localDate, createdAt, id) 复合游标——id 由 gen_random_uuid() 生成，随机不可比较大小，
   * 同一 created_at 的多行（批量导入常见）会因此漏行。
   * 改用「跳过前 N 条」的稳定偏移：过滤条件固定时结果确定、无重复无遗漏。
   */
  offset?: number;
  /** P13.8.7 关联状态：none = 未关联；topic = 已关联选题；idea = 已沉淀思想资产 */
  relationFilter?: 'none' | 'topic' | 'idea_card' | 'writing_task';
};

export type EntryListItem = {
  id: string;
  localDate: string;
  entryType: string;
  backfilled: boolean;
  currentText: string;
  createdAt: string;
  relationCount: number;
};

/**
 * 列表（P13.8.7）：服务端游标分页，按 (local_date DESC, created_at DESC) 排序。
 *
 * - 不再用固定 limit 截断更早记录：给定 cursor 可取下一页；
 * - 只取列表必要字段 + 关联数，正文在详情页再加载完整内容；
 * - 月份、类型、关键词、关联状态全部在 SQL 侧过滤。
 */
export async function listDailyEntries(
  ownerId: string,
  options: ListEntriesOptions = {},
): Promise<EntryListItem[]> {
  const limit = Math.max(1, Math.min(100, options.limit ?? 30));
  const conds = [eq(dailyEntries.ownerId, ownerId)];
  if (!options.includeDeleted) conds.push(isNull(dailyEntries.deletedAt));
  if (options.date) conds.push(eq(dailyEntries.localDate, options.date));
  if (options.entryType) conds.push(eq(dailyEntries.entryType, options.entryType));
  if (options.month) {
    const { monthBounds } = await import('@/lib/p13/shared');
    const { from, to } = monthBounds(options.month);
    conds.push(gte(dailyEntries.localDate, from), lte(dailyEntries.localDate, to));
  }
  if (options.search?.trim()) {
    const like = `%${options.search.trim().slice(0, 200)}%`;
    conds.push(or(ilike(dailyEntries.rawInput, like), ilike(dailyEntries.currentText, like))!);
  }
  // 关联状态筛选：用 IN 子查询列出符合条件的 entry_id，避免跨表 sql 模板的参数绑定问题。
  if (options.relationFilter === 'none') {
    conds.push(sql`${dailyEntries.id} NOT IN (
      SELECT r.entry_id FROM daily_entry_relations r WHERE r.owner_id = ${dailyEntries.ownerId}
    )`);
  } else if (options.relationFilter) {
    const kind = options.relationFilter;
    conds.push(sql`${dailyEntries.id} IN (
      SELECT r.entry_id FROM daily_entry_relations r
      WHERE r.owner_id = ${dailyEntries.ownerId} AND r.target_kind = ${kind}
    )`);
  }

  const rows = await db.select({
    id: dailyEntries.id,
    localDate: dailyEntries.localDate,
    entryType: dailyEntries.entryType,
    backfilled: dailyEntries.backfilled,
    // 列表只截取前 200 字预览，完整正文在详情页加载。
    currentText: sql<string>`left(${dailyEntries.currentText}, 200)`,
    createdAt: dailyEntries.createdAt,
  }).from(dailyEntries)
    .where(and(...conds))
    // 排序完全确定（含 id 决胜键），配合 offset 分页可保证无重复无遗漏。
    .orderBy(desc(dailyEntries.localDate), desc(dailyEntries.createdAt), desc(dailyEntries.id))
    .limit(limit)
    .offset(options.offset && options.offset > 0 ? options.offset : 0);

  // 关联数单独聚合一次：避免把相关子查询塞进跨表 sql 模板（参数绑定容易错位）。
  const ids = rows.map((r) => r.id);
  const counts = new Map<string, number>();
  if (ids.length > 0) {
    const countRows = await db.select({
      entryId: dailyEntryRelations.entryId,
      n: sql<number>`count(*)::int`,
    }).from(dailyEntryRelations)
      .where(and(
        eq(dailyEntryRelations.ownerId, ownerId),
        inArray(dailyEntryRelations.entryId, ids),
      ))
      .groupBy(dailyEntryRelations.entryId);
    for (const row of countRows) counts.set(row.entryId, Number(row.n));
  }

  return rows.map((r) => ({
    id: r.id,
    localDate: typeof r.localDate === 'string' ? r.localDate : String(r.localDate).slice(0, 10),
    entryType: r.entryType,
    backfilled: r.backfilled,
    currentText: r.currentText,
    createdAt: r.createdAt.toISOString(),
    relationCount: counts.get(r.id) ?? 0,
  }));
}

/**
 * 详情页前后导航（P13.8.7 §8.2.8）：取当前记录的前一笔/后一笔（按同一稳定排序）。
 *
 * 实现：先按稳定排序拿到全部 (id, localDate) 的 id 列表，在内存里定位当前项并取相邻两项。
 * 为什么不用 SQL 比较：id 是 gen_random_uuid() 随机值，不能当单调序列；
 * 同一 created_at 的多行也无法用 (localDate, createdAt) 唯一确定边界。
 * 记录量级在单作者千级，先取 id 列表开销可接受；如需更大规模，可改为维护 seq 列。
 * 到边界返回 null，不绕回。
 */
export async function getEntryNeighbors(ownerId: string, entryId: string): Promise<{
  prev: { id: string; localDate: string } | null;
  next: { id: string; localDate: string } | null;
}> {
  await requireActiveEntry(ownerId, entryId);
  const ordered = await db.select({ id: dailyEntries.id, localDate: dailyEntries.localDate })
    .from(dailyEntries)
    .where(and(eq(dailyEntries.ownerId, ownerId), isNull(dailyEntries.deletedAt)))
    .orderBy(desc(dailyEntries.localDate), desc(dailyEntries.createdAt), desc(dailyEntries.id));

  const index = ordered.findIndex((r) => r.id === entryId);
  if (index < 0) return { prev: null, next: null };
  const norm = (row?: { id: string; localDate: string }) =>
    row ? { id: row.id, localDate: typeof row.localDate === 'string' ? row.localDate : String(row.localDate).slice(0, 10) } : null;
  // 排序为「新 → 旧」：index-1 是更新的一条（上一笔），index+1 是更早的一条（下一笔）
  return { prev: norm(ordered[index - 1]), next: norm(ordered[index + 1]) };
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

/**
 * 统计：累计记录数、记录天数、今日是否已记录（今日按 owner 时区）。
 * P13.8.8：用数据库聚合，不把全历史行拉到 Node 里算。
 */
export async function entryStats(ownerId: string): Promise<{
  totalEntries: number; recordedDays: number; todayRecorded: boolean; today: string;
}> {
  const tz = await getOwnerTimezone(ownerId);
  const today = todayInTimezone(tz);
  const [row] = await db.select({
    total: sql<number>`count(*)::int`,
    days: sql<number>`count(distinct ${dailyEntries.localDate})::int`,
    todayCount: sql<number>`count(*) filter (where ${dailyEntries.localDate} = ${today})::int`,
  }).from(dailyEntries)
    .where(and(eq(dailyEntries.ownerId, ownerId), isNull(dailyEntries.deletedAt)));
  return {
    totalEntries: row?.total ?? 0,
    recordedDays: row?.days ?? 0,
    todayRecorded: (row?.todayCount ?? 0) > 0,
    today,
  };
}
