import 'server-only';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { reviewComments } from '@/lib/db/schema';
import { assertOwnsProject } from '@/lib/repo/writing';

/**
 * P9.5 批判编辑审查意见仓储。
 * 模型意见（source=ai）与确定性门禁（source=rule）分开保存；作者处置保留原因，避免无意义重复。
 */

export const REVIEW_CATEGORIES = ['fact', 'evidence', 'logic', 'expression', 'preference'] as const;
export type ReviewCategory = (typeof REVIEW_CATEGORIES)[number];
export const REVIEW_DECISIONS = ['pending', 'accepted', 'rejected', 'deferred'] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

/** 按 owner+project 读取审查意见，可按章节过滤；指定章节时只返回该章意见。 */
export async function listReviewComments(
  ownerId: string,
  projectId: string,
  chapterId?: string | undefined,
): Promise<typeof reviewComments.$inferSelect[]> {
  if (!(await assertOwnsProject(ownerId, projectId))) return [];
  const conditions = [eq(reviewComments.ownerId, ownerId), eq(reviewComments.projectId, projectId)];
  if (chapterId) conditions.push(eq(reviewComments.chapterId, chapterId));
  return db.select().from(reviewComments).where(and(...conditions));
}

/** 落一条模型审查意见；必须带原文摘句（定位到具体句段），事实/逻辑与偏好分类分开。 */
export async function addReviewComment(input: {
  ownerId: string;
  projectId: string;
  chapterId?: string | undefined;
  quote: string;
  offset?: number | undefined;
  length?: number | undefined;
  category: ReviewCategory;
  text: string;
  source: 'ai' | 'rule';
  turnId?: string | undefined;
}): Promise<typeof reviewComments.$inferSelect> {
  if (!(await assertOwnsProject(input.ownerId, input.projectId))) throw new Error('找不到这本稿子');
  if (!input.quote.trim()) throw new Error('审查意见必须指向具体句段');
  if (!REVIEW_CATEGORIES.includes(input.category)) throw new Error('意见分类不在可选范围');
  const rows = await db.insert(reviewComments).values({
    ownerId: input.ownerId,
    projectId: input.projectId,
    chapterId: input.chapterId ?? null,
    quote: input.quote.trim(),
    segmentOffset: input.offset ?? null,
    segmentLength: input.length ?? null,
    category: input.category,
    text: input.text,
    source: input.source,
    decision: 'pending',
    turnId: input.turnId ?? null,
  }).returning();
  const row = rows[0];
  if (!row) throw new Error('保存审查意见失败');
  return row;
}

/** 作者处置：接受/拒绝/暂缓；拒绝必须给原因，保留避免无意义重复。 */
export async function decideReviewComment(input: {
  ownerId: string;
  commentId: string;
  decision: ReviewDecision;
  reason?: string | undefined;
}): Promise<typeof reviewComments.$inferSelect | null> {
  if (!REVIEW_DECISIONS.includes(input.decision)) throw new Error('不支持的处置');
  if (input.decision === 'rejected' && !input.reason?.trim()) throw new Error('拒绝意见需要说明原因');
  const rows = await db.update(reviewComments)
    .set({
      decision: input.decision,
      rejectReason: input.decision === 'rejected' ? input.reason!.trim() : '',
      updatedAt: new Date(),
    })
    .where(and(
      eq(reviewComments.id, input.commentId),
      eq(reviewComments.ownerId, input.ownerId),
      eq(reviewComments.decision, 'pending'),
    ))
    .returning();
  return rows[0] ?? null;
}
