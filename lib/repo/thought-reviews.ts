import 'server-only';
import { createHash } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  insightFeedbackEvents,
  thoughtInsights,
  thoughtReviews,
} from '@/lib/db/schema';
import type { InsightDraft } from '@/lib/p15/insight-types';
import { AUTHOR_STATUSES, canonicalInsightDedupeKey, insightIsSafe } from '@/lib/p15/insight-types';
import { verifyEvidence } from '@/lib/p15/evidence';
import { sourceFingerprint, sourcePreview, tryMarkSourceChanged } from '@/lib/p157/sources';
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

/** 读取指定历史版本（owner 隔离），旧版只读不可覆盖。 */
export async function getReviewVersion(ownerId: string, periodKey: string, version: number): Promise<{
  review: ThoughtReviewRow;
  insights: ThoughtInsightRow[];
} | null> {
  const [review] = await db.select().from(thoughtReviews)
    .where(and(
      eq(thoughtReviews.ownerId, ownerId),
      eq(thoughtReviews.periodKey, periodKey),
      eq(thoughtReviews.version, version),
    ))
    .limit(1);
  if (!review) return null;
  const insights = await db.select().from(thoughtInsights)
    .where(and(eq(thoughtInsights.ownerId, ownerId), eq(thoughtInsights.reviewId, review.id)))
    .orderBy(thoughtInsights.insightType);
  return { review, insights };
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
      layer: draft.layer ?? 'observation',
      evidenceKind: draft.evidenceKind ?? (draft.isHypothesis ? 'hypothesis' : 'direct'),
      addedValue: draft.addedValue ?? '',
      dedupeKey: canonicalInsightDedupeKey(draft),
    }).onConflictDoNothing().returning();
    if (inserted) {
      rows.push(inserted);
      await tryMarkSourceChanged({
        ownerId,
        sourceType: 'thought_insight',
        sourceId: inserted.id,
        fingerprint: sourceFingerprint(sourcePreview(`${draft.summary}\n${draft.interpretation}`)),
      });
    } else skipped += 1;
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
 * P15.7：事务内用咨询锁保护版本号分配。
 * 同一 owner+period 的并发生成串行化，版本由事务内 max(version)+1 得出；
 * 极端情况下命中唯一约束时安全重试一次，仍冲突则明确报错，绝不静默覆盖旧版本。
 */
export async function createReviewAtomic(input: {
  ownerId: string;
  periodKey: string;
  scopeJson: Record<string, unknown>;
  sourceIds: string[];
  sourceFingerprint: string;
  sourceVersions: unknown[];
  configVersion: string;
  modelName: string;
  promptVersion: string;
  status: 'pending' | 'running' | 'done' | 'partial' | 'degraded' | 'failed' | 'cancelled';
  errorKind?: string | undefined;
  jobId?: string | undefined;
}): Promise<ThoughtReviewRow> {
  const insertOnce = () => db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${input.ownerId + ':' + input.periodKey}))`);
    const [latest] = await tx
      .select({ version: thoughtReviews.version })
      .from(thoughtReviews)
      .where(and(eq(thoughtReviews.ownerId, input.ownerId), eq(thoughtReviews.periodKey, input.periodKey)))
      .orderBy(desc(thoughtReviews.version))
      .limit(1);
    const [row] = await tx.insert(thoughtReviews).values({
      ownerId: input.ownerId,
      periodKey: input.periodKey,
      version: (latest?.version ?? 0) + 1,
      scopeJson: input.scopeJson,
      sourceIds: input.sourceIds,
      sourceFingerprint: input.sourceFingerprint,
      sourceVersions: input.sourceVersions,
      configVersion: input.configVersion,
      modelName: input.modelName,
      promptVersion: input.promptVersion,
      status: input.status,
      errorKind: input.errorKind ?? '',
      jobId: input.jobId ?? null,
      sourceCount: input.sourceIds.length,
    }).returning();
    if (!row) throw new ReviewAccessError('保存回顾失败');
    return row;
  });
  try {
    return await insertOnce();
  } catch (error) {
    if (error instanceof Error && /duplicate key|unique constraint/i.test(error.message)) {
      return insertOnce();
    }
    throw error;
  }
}

/**
 * P16 §2.8：回顾与洞察分层提交。
 * 先以 partial（生成中）创建回顾，洞察全部写入成功后再定稿为 done/degraded。
 * 中途失败则停在 partial，历史不虚报完整成功；重试靠 insight dedupeKey 唯一不重复插入。
 */
export async function finalizeReviewStatus(input: {
  ownerId: string;
  reviewId: uuidLike;
  status: 'done' | 'degraded' | 'failed';
  errorKind?: string | undefined;
}): Promise<ThoughtReviewRow> {
  const [row] = await db.update(thoughtReviews).set({
    status: input.status,
    errorKind: input.errorKind ?? '',
  }).where(and(eq(thoughtReviews.id, input.reviewId), eq(thoughtReviews.ownerId, input.ownerId))).returning();
  if (!row) throw new ReviewAccessError('更新回顾状态失败');
  return row;
}

/** 列出 partial（生成中断）回顾，供恢复重试；owner 隔离。 */
export async function listPartialReviews(ownerId: string): Promise<ThoughtReviewRow[]> {
  return db.select().from(thoughtReviews)
    .where(and(eq(thoughtReviews.ownerId, ownerId), eq(thoughtReviews.status, 'partial')))
    .orderBy(desc(thoughtReviews.createdAt));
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
  note?: string | undefined;
  requestKey?: string | undefined;
}): Promise<{ insight: ThoughtInsightRow; event: typeof insightFeedbackEvents.$inferSelect; reused: boolean } | null> {
  if (!AUTHOR_STATUSES.includes(input.verdict as (typeof AUTHOR_STATUSES)[number])) {
    throw new ReviewAccessError('无效的洞察反馈状态');
  }
  const note = (input.note ?? '').slice(0, 1000);
  // 同一 owner+洞察+结论+备注只产生一次事件；重复点击幂等，不同纠正内容仍可留痕。
  const requestKey = input.requestKey
    ?? createHash('sha256').update([input.ownerId, input.insightId, input.verdict, note].join('\u0000')).digest('hex');
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(thoughtInsights)
      .where(and(eq(thoughtInsights.id, input.insightId), eq(thoughtInsights.ownerId, input.ownerId)))
      .limit(1);
    if (!current) return null;
    const [prior] = await tx.select().from(insightFeedbackEvents)
      .where(and(eq(insightFeedbackEvents.ownerId, input.ownerId), eq(insightFeedbackEvents.requestKey, requestKey)))
      .limit(1);
    if (prior) return { insight: current, event: prior, reused: true };
    const [event] = await tx.insert(insightFeedbackEvents).values({
      ownerId: input.ownerId,
      insightId: input.insightId,
      fromStatus: current.authorStatus,
      toStatus: input.verdict,
      note,
      requestKey,
    }).onConflictDoNothing().returning();
    if (!event) {
      const [raced] = await tx.select().from(insightFeedbackEvents)
        .where(and(eq(insightFeedbackEvents.ownerId, input.ownerId), eq(insightFeedbackEvents.requestKey, requestKey)))
        .limit(1);
      return raced ? { insight: current, event: raced, reused: true } : null;
    }
    const [updated] = await tx.update(thoughtInsights)
      .set({ authorStatus: input.verdict, authorNote: note, updatedAt: new Date() })
      .where(and(eq(thoughtInsights.id, input.insightId), eq(thoughtInsights.ownerId, input.ownerId)))
      .returning();
    return updated ? { insight: updated, event, reused: false } : null;
  });
}

/** 读取某条洞察的反馈历史（作者可纠正、可回看）。 */
export async function listInsightFeedback(ownerId: string, insightId: string) {
  return db.select().from(insightFeedbackEvents)
    .where(and(eq(insightFeedbackEvents.ownerId, ownerId), eq(insightFeedbackEvents.insightId, insightId)))
    .orderBy(desc(insightFeedbackEvents.createdAt));
}
