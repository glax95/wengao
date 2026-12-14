import 'server-only';
import { and, desc, eq, isNull, like, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db/client';
import { topics, topicTaskLinks, type TopicRow } from '@/lib/db/schema';
import {
  canTransitionTopic,
  confirmedFields,
  isTopicStatus,
  isTopicSourceType,
  topicDedupeHash,
  MAIN_LIST_STATUSES,
  type TopicStatus,
} from '@/lib/p12/topic-status';
import { isContentForm, isChannelFamily, isWritingPurpose } from '@/lib/p11/taxonomy';
import { sourceFingerprint, sourcePreview, tryMarkSourceChanged } from '@/lib/p157/sources';

/** ownerId 永远来自会话，绝不从请求体取。 */
export class TopicAccessError extends Error {
  constructor(message = '找不到这条选题') {
    super(message);
    this.name = 'TopicAccessError';
  }
}

const titleLike = () => z.string().trim().max(300).optional().default('');
const listLike = (item: z.ZodTypeAny) => z.array(item).max(20).optional().default([]);

/** 快速记录只需 rawInput；其余字段全部可选，AI 建议不得进入 ownerConfirmedFields。 */
export const createTopicSchema = z.object({
  rawInput: z.string().trim().min(1).max(20000),
  title: titleLike(),
  sourceType: z.string().refine(isTopicSourceType, '来源类型不合法').default('manual_capture'),
  sourceRefs: z.array(z.unknown()).max(50).optional().default([]),
});

export const updateTopicSchema = z.object({
  title: titleLike(),
  summary: z.string().trim().max(4000).optional(),
  coreQuestion: z.string().trim().max(4000).optional(),
  coreAngle: z.string().trim().max(4000).optional(),
  intendedAudience: z.string().trim().max(2000).optional(),
  valueProposition: z.string().trim().max(4000).optional(),
  primaryPurpose: z.string().refine((v) => v === '' || isWritingPurpose(v), '写作目的不合法').optional(),
  suggestedContentForms: listLike(z.string().refine(isContentForm, '内容形态不合法')),
  suggestedChannels: listLike(z.string().refine(isChannelFamily, '渠道族不合法')),
  evidenceGaps: listLike(z.string().trim().min(1).max(500)),
  /** 只有显式传 true 才算作者确认；AI 写入不得带此标记。 */
  confirmFields: z.array(z.string().trim().max(60)).max(20).optional().default([]),
  status: z.string().refine(isTopicStatus, '选题状态不合法').optional(),
});

export type ListTopicsOptions = {
  status?: string | undefined;
  search?: string | undefined;
  includeArchived?: boolean | undefined;
  limit?: number | undefined;
};

/** 默认只列未归档；归档可通过 includeArchived/status=archived 显式查看。 */
export async function listTopics(
  ownerId: string,
  options: ListTopicsOptions = {},
): Promise<TopicRow[]> {
  const conds = [eq(topics.ownerId, ownerId)];
  if (options.status && isTopicStatus(options.status)) {
    conds.push(eq(topics.status, options.status));
  } else if (!options.includeArchived) {
    conds.push(isNull(topics.archivedAt));
  }
  if (options.search && options.search.trim()) {
    const needle = `%${options.search.trim().slice(0, 200)}%`;
    conds.push(
      or(
        like(topics.title, needle),
        like(topics.rawInput, needle),
        like(topics.coreQuestion, needle),
      ) ?? sql`true`,
    );
  }
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 200);
  return db
    .select()
    .from(topics)
    .where(and(...conds))
    .orderBy(desc(topics.updatedAt))
    .limit(limit);
}

/** 归档/恢复/状态流转的唯一入口；CAS 用 updatedAt 防止多窗口静默覆盖。 */
export async function getTopic(ownerId: string, topicId: string): Promise<TopicRow | null> {
  const [row] = await db
    .select()
    .from(topics)
    .where(and(eq(topics.id, topicId), eq(topics.ownerId, ownerId)))
    .limit(1);
  return row ?? null;
}

async function requireTopic(ownerId: string, topicId: string): Promise<TopicRow> {
  const row = await getTopic(ownerId, topicId);
  if (!row) throw new TopicAccessError();
  return row;
}

/**
 * 快速记录。重复请求（相同原文 + 60 秒内）返回既有行而非新建，保证双击幂等。
 * 不做语义去重：dedupeHash 只供 UI 提示「可能重复」，绝不合并或删除。
 */
export async function createTopic(ownerId: string, raw: unknown): Promise<TopicRow> {
  const parsed = createTopicSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? '选题内容不合法');
  }
  const dedupeHash = topicDedupeHash(parsed.data.rawInput);
  const [existing] = await db
    .select()
    .from(topics)
    .where(
      and(
        eq(topics.ownerId, ownerId),
        eq(topics.dedupeHash, dedupeHash),
        sql`${topics.createdAt} > now() - interval '60 seconds'`,
      ),
    )
    .orderBy(desc(topics.createdAt))
    .limit(1);
  if (existing) return existing;
  const [row] = await db
    .insert(topics)
    .values({
      ownerId,
      rawInput: parsed.data.rawInput,
      title: parsed.data.title,
      sourceType: parsed.data.sourceType,
      sourceRefs: parsed.data.sourceRefs,
      status: 'inbox',
      dedupeHash,
    })
    .returning();
  if (!row) throw new Error('选题写入失败：数据库没有返回记录');
  await tryMarkSourceChanged({
    ownerId,
    sourceType: 'topic',
    sourceId: row.id,
    fingerprint: sourceFingerprint(sourcePreview(`${row.summary}\n${row.coreQuestion}\n${row.coreAngle}\n${row.rawInput}`)),
  });
  return row;
}

/** 结构化补全；rawInput 不接受更新，AI 建议不能伪装成作者确认。 */
export async function updateTopic(
  ownerId: string,
  topicId: string,
  raw: unknown,
): Promise<TopicRow> {
  const current = await requireTopic(ownerId, topicId);
  const parsed = updateTopicSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? '选题更新不合法');
  }
  const data = parsed.data;
  const allowed = data.confirmFields.filter((field) =>
    ['title', 'summary', 'coreQuestion', 'coreAngle', 'intendedAudience', 'valueProposition', 'primaryPurpose'].includes(field),
  );
  const nextConfirmed = allowed.reduce((acc, field) => confirmedFields(acc, field), current.ownerConfirmedFields);
  const [row] = await db
    .update(topics)
    .set({
      title: data.title || current.title,
      summary: data.summary ?? current.summary,
      coreQuestion: data.coreQuestion ?? current.coreQuestion,
      coreAngle: data.coreAngle ?? current.coreAngle,
      intendedAudience: data.intendedAudience ?? current.intendedAudience,
      valueProposition: data.valueProposition ?? current.valueProposition,
      primaryPurpose: data.primaryPurpose === '' ? null : (data.primaryPurpose ?? current.primaryPurpose),
      suggestedContentForms: data.suggestedContentForms,
      suggestedChannels: data.suggestedChannels,
      evidenceGaps: data.evidenceGaps,
      ownerConfirmedFields: nextConfirmed,
      updatedAt: new Date(),
    })
    .where(and(eq(topics.id, topicId), eq(topics.ownerId, ownerId)))
    .returning();
  if (!row) throw new TopicAccessError();
  await tryMarkSourceChanged({
    ownerId,
    sourceType: 'topic',
    sourceId: row.id,
    fingerprint: sourceFingerprint(sourcePreview(`${row.summary}\n${row.coreQuestion}\n${row.coreAngle}\n${row.rawInput}`)),
  });
  return row;
}

/** 状态流转：不合法的后继直接拒绝；in_progress 由任务派生时联动，不在普通编辑里随便写。 */
export async function setTopicStatus(
  ownerId: string,
  topicId: string,
  next: string,
): Promise<TopicRow> {
  const current = await requireTopic(ownerId, topicId);
  if (!isTopicStatus(next) || !canTransitionTopic(current.status, next)) {
    throw new Error(`选题状态不能从 ${current.status} 变为 ${next}`);
  }
  const [row] = await db
    .update(topics)
    .set({
      status: next,
      archivedAt: next === 'archived' ? (current.archivedAt ?? new Date()) : null,
      updatedAt: new Date(),
    })
    .where(and(eq(topics.id, topicId), eq(topics.ownerId, ownerId)))
    .returning();
  if (!row) throw new TopicAccessError();
  return row;
}

/** 删除只清理选题自身与关联边；写作任务、思想资产、知识源一律不动。 */
export async function deleteTopic(ownerId: string, topicId: string): Promise<void> {
  await requireTopic(ownerId, topicId);
  await db.transaction(async (tx) => {
    await tx.delete(topicTaskLinks).where(and(eq(topicTaskLinks.ownerId, ownerId), eq(topicTaskLinks.topicId, topicId)));
    await tx.delete(topics).where(and(eq(topics.id, topicId), eq(topics.ownerId, ownerId)));
  });
}

/** 按相似指纹列出「可能重复」候选，只提示不处理。 */
export async function listPossibleDuplicates(
  ownerId: string,
  dedupeHash: string,
  excludeId?: string,
): Promise<TopicRow[]> {
  if (!dedupeHash) return [];
  const conds = [eq(topics.ownerId, ownerId), eq(topics.dedupeHash, dedupeHash), isNull(topics.archivedAt)];
  if (excludeId) conds.push(sql`${topics.id} <> ${excludeId}::uuid`);
  return db.select().from(topics).where(and(...conds)).limit(5);
}

/** 主列表分组计数（默认五组，归档不混入）。 */
export async function countTopicsByStatus(ownerId: string): Promise<Record<TopicStatus, number>> {
  const rows = await db
    .select({ status: topics.status, count: sql<number>`count(*)::int` })
    .from(topics)
    .where(and(eq(topics.ownerId, ownerId), isNull(topics.archivedAt)))
    .groupBy(topics.status);
  const result = Object.fromEntries(MAIN_LIST_STATUSES.map((s) => [s, 0])) as Record<TopicStatus, number>;
  for (const row of rows) if (isTopicStatus(row.status)) result[row.status] = row.count;
  return result;
}

