import 'server-only';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  insightFeedbackEvents,
  thoughtInsights,
  thoughtReviews,
} from '@/lib/db/schema';
import type { InsightDraft } from '@/lib/p15/insight-types';
import { AUTHOR_STATUSES, insightIsSafe } from '@/lib/p15/insight-types';
import { verifyEvidence } from '@/lib/p15/evidence';
import type { ThoughtReviewRow, ThoughtInsightRow, P15EvidenceRef } from '@/lib/db/schema';

/**
 * P15.1 回顾与洞察仓储（§24.3–24.6）。
 * - 指纹 + 配置版本命中即复用，来源变化产新版本、旧版保留；
 * - 洞察落库前二次校验来源与措辞，AI 解释与事实字段分列；
 * - 作者反馈 append-only，纠正/拒绝不删原始记录、不覆盖旧洞察。
 */

export class ReviewAccessError extends Error {
  constructor(message = '回顾不存在或无权访问') {
    super(message);
    this.name = 'ReviewAccessError';
  }
}

export type GenerateReviewResult = {
  review: ThoughtReviewRow;
  insights: ThoughtInsightRow[];
  created: boolean;
  reusedByFingerprint: boolean;
  degraded: boolean;
  reason: string;
};

/** 按周期取最新回顾版本（含全部作者状态），owner 隔离。 */
export async function getLatestReview(ownerId: string, periodKey: string): Promise<{
  review: ThoughtReviewRow;
  insights: ThoughtInsightRow[];
} | null> {
  const [review] = await db.select().from(thoughtReviews)
    .where(and(eq(thoughtReviews.ownerId, ownerId), eq(thoughtReviews.periodKey, periodKey)))
    .orderBy(desc(thoughtReviews.version))
    .limit(1);
  if (!review) return null;
  const insights = await db.select().from(thoughtInsights)
    .where(and(eq(thoughtInsights.ownerId, ownerId), eq(thoughtInsights.reviewId, review.id)))
    .orderBy(thoughtInsights.insightType);
  return { review, insights };
}

/** 列出某周期所有历史版本（旧版可回看，§24.6）。 */
export async function listReviewVersions(ownerId: string, periodKey: string): Promise<ThoughtReviewRow[]> {
  return db.select().from(thoughtReviews)
    .where(and(eq(thoughtReviews.ownerId, ownerId), eq(thoughtReviews.periodKey, periodKey)))
    .orderBy(desc(thoughtReviews.version));
}

/** 按洞察 id 取单条（owner 隔离），用于反馈。 */
export async function getInsight(ownerId: string, insightId: string): Promise<ThoughtInsightRow | null> {
  const [row] = await db.select().from(thoughtInsights)
    .where(and(eq(thoughtInsights.id, insightId), eq(thoughtInsights.ownerId, ownerId)))
    .limit(1);
  return row ?? null;
}

/**
 * 落库一批洞察草稿：先做来源二次校验与措辞门禁，过滤掉失效来源与不安全草稿。
 * 返回真正写入的行；同版本同类型同 dedupeKey 冲突时跳过（幂等、不重复扣费）。
 */
export async function saveInsights(
  ownerId: string,
  reviewId: uuidLike,
  drafts: InsightDraft[],
): Promise<{ rows: ThoughtInsightRow[]; skipped: number }> {
  const rows: ThoughtInsightRow[] = [];
  let skipped = 0;
  for (const draft of drafts) {
    if (!insightIsSafe(draft).ok) { skipped += 1; continue; }
    const check = await verifyEvidence(ownerId, draft.evidenceRefs as P15EvidenceRef[]);
    if (check.valid.length === 0) { skipped += 1; continue; }
    const validRefs = check.valid.map((v) => ({
      type: v.type,
      id: v.id,
      ...(v.excerpt ? { excerpt: v.excerpt } : {}),
    }));
    const [inserted] = await db.insert(thoughtInsights).values({
      ownerId,
      reviewId,
      insightType: draft.insightType,
      title: draft.title,
      summary: draft.summary,
      interpretation: draft.interpretation,
      evidenceRefs: validRefs,
      evidenceExcerpts: draft.evidenceExcerpts,
      confidence: draft.confidence,
      isHypothesis: draft.isHypothesis,
      dedupeKey: draft.dedupeKey,
    }).onConflictDoNothing().returning();
    if (inserted) rows.push(inserted);
    else skipped += 1;
  }
  return { rows, skipped };
}

type uuidLike = string;

/** 创建一次回顾运行记录（版本由调用方计算），owner 隔离。 */
export async function createReview(input: {
  ownerId: string;
  periodKey: string;
  version: number;
  scopeJson: Record<string, unknown>;
  sourceIds: string[];
  sourceFingerprint: string;
  sourceVersions: unknown[];
  configVersion: string;
  modelName: string;
  promptVersion: string;
  status: 'done' | 'degraded';
}): Promise<ThoughtReviewRow> {
  const [row] = await db.insert(thoughtReviews).values({
    ownerId: input.ownerId,
    periodKey: input.periodKey,
    version: input.version,
    scopeJson: input.scopeJson,
    sourceIds: input.sourceIds,
    sourceFingerprint: input.sourceFingerprint,
    sourceVersions: input.sourceVersions,
    configVersion: input.configVersion,
    modelName: input.modelName,
    promptVersion: input.promptVersion,
    status: input.status,
  }).returning();
  if (!row) throw new ReviewAccessError('保存回顾失败');
  return row;
}

/**
 * 作者对单条洞察表态：认可/部分认可/纠正/拒绝。
 * - 状态只允许合法枚举；
 * - append 反馈事件，原洞察状态更新，原记录不动；
 * - owner 校验两层（先查洞察归属，再带 owner 条件更新）。
 */
export async function setInsightFeedback(input: {
  ownerId: string;
  insightId: string;
  verdict: string;
  note?: string;
}): Promise<{ insight: ThoughtInsightRow; event: typeof insightFeedbackEvents.$inferSelect } | null> {
  if (!AUTHOR_STATUSES.includes(input.verdict as (typeof AUTHOR_STATUSES)[number])) {
    throw new ReviewAccessError('无效的洞察反馈状态');
  }
  const current = await getInsight(input.ownerId, input.insightId);
  if (!current) return null;
  const note = (input.note ?? '').slice(0, 1000);
  const [event] = await db.insert(insightFeedbackEvents).values({
    ownerId: input.ownerId,
    insightId: input.insightId,
    fromStatus: current.authorStatus,
    toStatus: input.verdict,
    note,
  }).returning();
  const [updated] = await db.update(thoughtInsights)
    .set({ authorStatus: input.verdict, authorNote: note, updatedAt: new Date() })
    .where(and(eq(thoughtInsights.id, input.insightId), eq(thoughtInsights.ownerId, input.ownerId)))
    .returning();
  return updated && event ? { insight: updated, event } : null;
}

/** 读取某条洞察的反馈历史（作者可纠正、可回看）。 */
export async function listInsightFeedback(ownerId: string, insightId: string) {
  return db.select().from(insightFeedbackEvents)
    .where(and(eq(insightFeedbackEvents.ownerId, ownerId), eq(insightFeedbackEvents.insightId, insightId)))
    .orderBy(desc(insightFeedbackEvents.createdAt));
}
