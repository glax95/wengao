import 'server-only';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { dailyEntries, topics, weeklyReviewTopics, weeklyReviews } from '@/lib/db/schema';
import { proposeWeeklyReview, validateWeeklyProposal } from '@/lib/p13/weekly';
import { entryTextHashOf, sourceFingerprintOf } from '@/lib/p13/idempotency';
import type { WeeklyReviewRow } from '@/lib/db/schema';
import { requireActiveEntry } from './daily-entries';
import { createTopic } from './topics';

export class ReviewAccessError extends Error {
  constructor(message = '回顾不存在') {
    super(message);
    this.name = 'ReviewAccessError';
  }
}

const CONFIG_VERSION = 'p13.4-deterministic-v1';

/** 某周的真实来源（未软删除），附内容 Hash，用于计算指纹与来源版本快照。 */
async function loadWeekSources(ownerId: string, weekStart: string, weekEnd: string) {
  const rows = await db.select({
    id: dailyEntries.id,
    rawInput: dailyEntries.rawInput,
    currentText: dailyEntries.currentText,
    localDate: dailyEntries.localDate,
    entryType: dailyEntries.entryType,
  }).from(dailyEntries)
    .where(and(
      eq(dailyEntries.ownerId, ownerId),
      isNull(dailyEntries.deletedAt),
    ));
  // 日期列按本地日期比较；用字符串切片避免时区干扰。
  return rows
    .filter((r) => {
      const d = typeof r.localDate === 'string' ? r.localDate : String(r.localDate).slice(0, 10);
      return d >= weekStart && d <= weekEnd;
    })
    .slice(0, 200)
    .map((r) => ({
      ...r,
      localDateStr: typeof r.localDate === 'string' ? r.localDate : String(r.localDate).slice(0, 10),
      textHash: entryTextHashOf(r.currentText),
    }));
}

/**
 * 生成周回顾（P13.8.4）。
 *
 * 版本语义：
 * - 以「来源指纹」而非固定周范围判断是否需要新版本；
 * - 来源指纹未变化 → 复用现有最新版本，不重复生成（省成本），除非 force；
 * - 来源有新增/修改/删除 → 生成新版本，旧版本原样保留。
 */
export async function generateWeeklyReview(
  ownerId: string,
  weekStart: string,
  weekEnd: string,
  requestKey: string,
  options: { force?: boolean } = {},
): Promise<{
  review: WeeklyReviewRow;
  created: boolean;
  insufficient: boolean;
  highlights: unknown[];
  reusedByFingerprint: boolean;
}> {
  const sources = await loadWeekSources(ownerId, weekStart, weekEnd);
  const fingerprint = sourceFingerprintOf(sources.map((s) => ({ id: s.id, textHash: s.textHash })));

  // requestKey 幂等：同键直接返回该次结果（网络重试）。
  const [byKey] = await db.select().from(weeklyReviews)
    .where(and(eq(weeklyReviews.ownerId, ownerId), eq(weeklyReviews.requestKey, requestKey)))
    .limit(1);
  if (byKey) {
    return {
      review: byKey, created: false, insufficient: byKey.insufficient,
      highlights: byKey.highlights as unknown[], reusedByFingerprint: false,
    };
  }

  const [latest] = await db.select().from(weeklyReviews)
    .where(and(eq(weeklyReviews.ownerId, ownerId), eq(weeklyReviews.weekStart, weekStart)))
    .orderBy(desc(weeklyReviews.version))
    .limit(1);

  // 指纹一致且未强制刷新 → 复用最新版，不消耗任何计算。
  if (latest && latest.sourceFingerprint === fingerprint && !options.force) {
    return {
      review: latest, created: false, insufficient: latest.insufficient,
      highlights: latest.highlights as unknown[], reusedByFingerprint: true,
    };
  }

  const proposal = proposeWeeklyReview(
    sources.map((s) => ({
      id: s.id, rawInput: s.rawInput, currentText: s.currentText,
      localDate: s.localDateStr, entryType: s.entryType,
    })),
    weekStart,
    weekEnd,
  );
  const checked = validateWeeklyProposal(proposal);
  if (!checked.ok) throw new ReviewAccessError(checked.reason);

  const version = (latest?.version ?? 0) + 1;
  const sourceVersions = sources.map((s) => ({
    entryId: s.id, textHash: s.textHash, localDate: s.localDateStr,
  }));

  const [created] = await db.insert(weeklyReviews).values({
    ownerId,
    weekStart,
    weekEnd,
    version,
    requestKey,
    highlights: checked.proposal.highlights as unknown as object[],
    sourceEntryIds: checked.proposal.sourceEntryIds,
    insufficient: checked.proposal.insufficient,
    sourceKind: 'deterministic',
    promptVersion: CONFIG_VERSION,
    modelName: '',
    sourceFingerprint: fingerprint,
    sourceVersions,
    configVersion: CONFIG_VERSION,
  }).returning();
  if (!created) throw new ReviewAccessError('保存回顾失败');

  return {
    review: created, created: true,
    insufficient: created.insufficient,
    highlights: created.highlights as unknown[],
    reusedByFingerprint: false,
  };
}

/** 列出历史回顾（owner 隔离，按周倒序、版本倒序），用于「同一周多个版本」。 */
export async function listWeeklyReviews(ownerId: string): Promise<WeeklyReviewRow[]> {
  return db.select().from(weeklyReviews)
    .where(eq(weeklyReviews.ownerId, ownerId))
    .orderBy(desc(weeklyReviews.weekStart), desc(weeklyReviews.version));
}

/**
 * 读取某份回顾的完整内容（P13.8.4 §5.2.6），并标注每条来源当前是否可用。
 * 来源被软删除时不伪造内容，明确告知「来源已删除」。
 */
export async function getWeeklyReviewDetail(ownerId: string, reviewId: string) {
  const [review] = await db.select().from(weeklyReviews)
    .where(and(eq(weeklyReviews.id, reviewId), eq(weeklyReviews.ownerId, ownerId)))
    .limit(1);
  if (!review) throw new ReviewAccessError();

  const versions = (review.sourceVersions as Array<{ entryId: string; textHash: string; localDate: string }>) ?? [];
  const entryIds = versions.map((v) => v.entryId);
  const liveRows = entryIds.length === 0 ? [] : await db.select({
    id: dailyEntries.id,
    currentText: dailyEntries.currentText,
    deletedAt: dailyEntries.deletedAt,
  }).from(dailyEntries)
    .where(and(eq(dailyEntries.ownerId, ownerId)));
  const liveMap = new Map(liveRows.map((r) => [r.id, r]));

  const sources = versions.map((v) => {
    const live = liveMap.get(v.entryId);
    const deleted = !live || live.deletedAt !== null;
    const changed = !deleted && entryTextHashOf(live.currentText) !== v.textHash;
    return {
      entryId: v.entryId,
      localDate: v.localDate,
      /** available = 仍可访问；deleted = 已删除；changed = 内容已变（本回顾基于旧版本） */
      status: deleted ? 'deleted' : changed ? 'changed' : 'unchanged',
      available: !deleted,
      excerpt: deleted ? null : live.currentText.slice(0, 120),
    };
  });

  const savedTopics = await db.select({
    highlightKey: weeklyReviewTopics.highlightKey,
    topicId: weeklyReviewTopics.topicId,
    action: weeklyReviewTopics.action,
  }).from(weeklyReviewTopics)
    .where(and(eq(weeklyReviewTopics.ownerId, ownerId), eq(weeklyReviewTopics.reviewId, reviewId)));

  return {
    review,
    sources,
    savedTopics,
    // 同一周的全部版本，供界面切换查看
    versions: await db.select({
      id: weeklyReviews.id, version: weeklyReviews.version, createdAt: weeklyReviews.createdAt,
      sourceFingerprint: weeklyReviews.sourceFingerprint,
    }).from(weeklyReviews)
      .where(and(eq(weeklyReviews.ownerId, ownerId), eq(weeklyReviews.weekStart, review.weekStart)))
      .orderBy(desc(weeklyReviews.version)),
  };
}

/**
 * 把回顾中的潜在选题保存到 P12 选题库（P13.8.5 幂等）。
 *
 * 幂等语义：
 * - 每条 highlight 有稳定 highlightKey（优先用其自带 key，否则按内容哈希生成）；
 * - `(owner, review_id, highlight_key)` 唯一，重复点击/刷新/并发都只关联一个 Topic；
 * - 已保存过则直接返回既有 Topic，不再创建。
 */
export async function saveReviewHighlightAsTopic(
  ownerId: string,
  reviewId: string,
  highlightIndex: number,
  options: { highlightKey?: string; mergeIntoTopicId?: string } = {},
) {
  const [review] = await db.select().from(weeklyReviews)
    .where(and(eq(weeklyReviews.id, reviewId), eq(weeklyReviews.ownerId, ownerId)))
    .limit(1);
  if (!review) throw new ReviewAccessError();
  const highlights = review.highlights as {
    kind?: string; text?: string; basis?: string; sourceEntryIds?: string[]; highlightKey?: string;
  }[];
  const highlight = highlights[highlightIndex];
  if (!highlight || highlight.kind !== 'potential' || !highlight.text) {
    throw new ReviewAccessError('只能把「潜在选题」类要点保存到选题库');
  }

  const highlightKey = options.highlightKey
    ?? highlight.highlightKey
    ?? entryTextHashOf(highlight.text).slice(0, 32);

  // 幂等：已保存过直接返回既有关系。
  const [existing] = await db.select().from(weeklyReviewTopics)
    .where(and(
      eq(weeklyReviewTopics.ownerId, ownerId),
      eq(weeklyReviewTopics.reviewId, reviewId),
      eq(weeklyReviewTopics.highlightKey, highlightKey),
    )).limit(1);
  if (existing) {
    return { topicId: existing.topicId, highlightKey, reused: true, action: existing.action };
  }

  const sourceIds = (highlight.sourceEntryIds ?? []).slice(0, 20);

  // 合并到已有选题：只建立关联，不新建 Topic。
  if (options.mergeIntoTopicId) {
    const [target] = await db.select({ id: topics.id }).from(topics)
      .where(and(eq(topics.id, options.mergeIntoTopicId), eq(topics.ownerId, ownerId)))
      .limit(1);
    if (!target) throw new ReviewAccessError('要合并的选题不存在');
    const [link] = await db.insert(weeklyReviewTopics).values({
      ownerId, reviewId, highlightKey, topicId: target.id, action: 'merged',
    }).onConflictDoNothing().returning();
    if (!link) {
      const [again] = await db.select().from(weeklyReviewTopics)
        .where(and(
          eq(weeklyReviewTopics.ownerId, ownerId),
          eq(weeklyReviewTopics.reviewId, reviewId),
          eq(weeklyReviewTopics.highlightKey, highlightKey),
        )).limit(1);
      return { topicId: again?.topicId ?? target.id, highlightKey, reused: true, action: 'merged' };
    }
    return { topicId: target.id, highlightKey, reused: false, action: 'merged' };
  }

  const topic = await createTopic(ownerId, {
    rawInput: highlight.text,
    sourceType: 'personal_knowledge',
    sourceRefs: sourceIds.map((id) => ({ kind: 'daily_entry', id, reviewId })),
  });

  // 建立关系；若并发下已被写入，保留先写入者，删除本次新建的重复 Topic 会造成数据丢失，
  // 因此这里只记录关系，重复关系由唯一约束兜住（onConflictDoNothing）。
  await db.insert(weeklyReviewTopics).values({
    ownerId, reviewId, highlightKey, topicId: topic.id, action: 'created',
  }).onConflictDoNothing();

  const [finalRow] = await db.select().from(weeklyReviewTopics)
    .where(and(
      eq(weeklyReviewTopics.ownerId, ownerId),
      eq(weeklyReviewTopics.reviewId, reviewId),
      eq(weeklyReviewTopics.highlightKey, highlightKey),
    )).limit(1);

  return {
    topicId: finalRow?.topicId ?? topic.id,
    highlightKey,
    reused: finalRow?.topicId !== topic.id,
    action: 'created' as const,
  };
}

/** 目标 Topic 被删除/归档时的关系处理：返回关系但标注目标不可用，不静默丢弃。 */
export async function listReviewTopicLinks(ownerId: string, reviewId: string) {
  const rows = await db.select({
    highlightKey: weeklyReviewTopics.highlightKey,
    topicId: weeklyReviewTopics.topicId,
    action: weeklyReviewTopics.action,
    createdAt: weeklyReviewTopics.createdAt,
  }).from(weeklyReviewTopics)
    .where(and(eq(weeklyReviewTopics.ownerId, ownerId), eq(weeklyReviewTopics.reviewId, reviewId)));

  if (rows.length === 0) return [];
  const topicRows = await db.select({ id: topics.id, title: topics.title, rawInput: topics.rawInput, archivedAt: topics.archivedAt })
    .from(topics).where(eq(topics.ownerId, ownerId));
  const map = new Map(topicRows.map((t) => [t.id, t]));

  return rows.map((r) => {
    const target = map.get(r.topicId);
    return {
      ...r,
      topicTitle: target ? (target.title || target.rawInput.slice(0, 40)) : null,
      available: Boolean(target) && !target?.archivedAt,
      status: !target ? 'deleted' : target.archivedAt ? 'archived' : 'active',
    };
  });
}

/** 作者对回顾要点反馈（有帮助/不准确），不改原始记录。 */
export async function addReviewFeedback(
  ownerId: string,
  reviewId: string,
  highlightKey: string,
  verdict: 'helpful' | 'inaccurate',
  note = '',
): Promise<unknown[]> {
  const [review] = await db.select().from(weeklyReviews)
    .where(and(eq(weeklyReviews.id, reviewId), eq(weeklyReviews.ownerId, ownerId)))
    .limit(1);
  if (!review) throw new ReviewAccessError();
  // requireActiveEntry 不适用于回顾；这里仅校验 owner 与存在性（上方已做）。
  const feedback = [...(review.feedback as unknown[] ?? [])];
  feedback.push({ highlightKey, verdict, note: note.slice(0, 500), at: new Date().toISOString() });
  const [updated] = await db.update(weeklyReviews).set({ feedback })
    .where(and(eq(weeklyReviews.id, reviewId), eq(weeklyReviews.ownerId, ownerId)))
    .returning();
  if (!updated) throw new ReviewAccessError();
  return updated.feedback as unknown[];
}

/** 供其他模块复用的活跃记录校验（保留导入语义一致）。 */
export { requireActiveEntry };
