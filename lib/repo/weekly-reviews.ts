import 'server-only';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { weeklyReviews } from '@/lib/db/schema';
import { proposeWeeklyReview, validateWeeklyProposal } from '@/lib/p13/weekly';
import type { WeeklyReviewRow } from '@/lib/db/schema';
import { listDailyEntries } from './daily-entries';
import { createTopic } from './topics';

export class ReviewAccessError extends Error {
  constructor(message = '回顾不存在') {
    super(message);
    this.name = 'ReviewAccessError';
  }
}

/** 生成周回顾：requestKey 幂等（同周同键直接返回旧版），数据不足不编造。 */
export async function generateWeeklyReview(
  ownerId: string,
  weekStart: string,
  weekEnd: string,
  requestKey: string,
): Promise<{ review: WeeklyReviewRow; created: boolean; insufficient: boolean; highlights: unknown[] }> {
  const [existing] = await db.select().from(weeklyReviews)
    .where(and(eq(weeklyReviews.ownerId, ownerId), eq(weeklyReviews.requestKey, requestKey)))
    .limit(1);
  if (existing) {
    return {
      review: existing, created: false, insufficient: existing.insufficient,
      highlights: existing.highlights as unknown[],
    };
  }

  // 只取该周范围内的真实记录（按本地日期过滤，上限 200 控制 Token/成本）。
  const rows = (await listDailyEntries(ownerId, { limit: 200 }))
    .filter((e) => e.localDate >= weekStart && e.localDate <= weekEnd);
  const proposal = proposeWeeklyReview(
    rows.map((e) => ({
      id: e.id, rawInput: e.rawInput, currentText: e.currentText,
      localDate: e.localDate, entryType: e.entryType,
    })),
    weekStart,
    weekEnd,
  );
  const checked = validateWeeklyProposal(proposal);
  if (!checked.ok) throw new ReviewAccessError(checked.reason);

  const versionRows = await db.select({ version: weeklyReviews.version })
    .from(weeklyReviews)
    .where(and(eq(weeklyReviews.ownerId, ownerId), eq(weeklyReviews.weekStart, weekStart)))
    .orderBy(desc(weeklyReviews.version));
  const version = (versionRows[0]?.version ?? 0) + 1;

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
    promptVersion: 'p13.4-deterministic-v1',
    modelName: '',
  }).returning();
  if (!created) throw new ReviewAccessError('保存回顾失败');

  return {
    review: created, created: true,
    insufficient: created.insufficient,
    highlights: created.highlights as unknown[],
  };
}

/** 列出历史回顾（owner 隔离，按周倒序）。 */
export async function listWeeklyReviews(ownerId: string): Promise<WeeklyReviewRow[]> {
  return db.select().from(weeklyReviews)
    .where(eq(weeklyReviews.ownerId, ownerId))
    .orderBy(desc(weeklyReviews.weekStart));
}

/**
 * 把回顾中的潜在选题保存到 P12 选题库：复用 createTopic，带 Daily Entry 来源引用。
 * 不自动开题；未经用户点按不会调用本函数。
 */
export async function saveReviewHighlightAsTopic(
  ownerId: string,
  reviewId: string,
  highlightIndex: number,
) {
  const [review] = await db.select().from(weeklyReviews)
    .where(and(eq(weeklyReviews.id, reviewId), eq(weeklyReviews.ownerId, ownerId)))
    .limit(1);
  if (!review) throw new ReviewAccessError();
  const highlights = review.highlights as { kind?: string; text?: string; basis?: string; sourceEntryIds?: string[] }[];
  const highlight = highlights[highlightIndex];
  if (!highlight || highlight.kind !== 'potential' || !highlight.text) {
    throw new ReviewAccessError('只能把「潜在选题」类要点保存到选题库');
  }
  const sourceIds = (highlight.sourceEntryIds ?? []).slice(0, 20);
  const topic = await createTopic(ownerId, {
    rawInput: highlight.text,
    sourceType: 'personal_knowledge',
    sourceRefs: sourceIds.map((id) => ({ kind: 'daily_entry', id, reviewId })),
  });
  return { topicId: topic.id, sourceEntryIds: sourceIds };
}
