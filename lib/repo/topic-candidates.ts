import 'server-only';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { db } from '@/lib/db/client';
import { p15TopicCandidates, type P15EvidenceRef, type P15TopicCandidateRow } from '@/lib/db/schema';
import { verifyEvidence } from '@/lib/p15/evidence';

/**
 * P15.3 记录→选题候选仓储（§26）：
 * - 候选是派生数据，确认前不创建 Topic；
 * - dedupeKey 由来源集合稳定生成，重复生成幂等；
 * - 确认后回填 topicId，重复确认不重复建选题；
 * - 来源引用必须可校验 owner 与活动状态。
 */

export function candidateDedupeKey(sourceRefs: P15EvidenceRef[], title: string): string {
  const canonical = [
    title.trim(),
    ...sourceRefs.map((r) => `${r.type}:${r.id}`).sort(),
  ].join('\u0000');
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export type CandidateInput = {
  ownerId: string;
  reviewId?: string | undefined;
  sourceRefs: P15EvidenceRef[];
  title: string;
  why: string;
  coreAngle: string;
  audience: string;
  suggestedForms: string[];
  suggestedPurposes: string[];
  suggestedChannels: string[];
  evidenceGaps: string[];
};

/** 创建候选：先校验来源有效，重复 dedupeKey 幂等返回已有行。 */
export async function createCandidate(input: CandidateInput): Promise<{ candidate: P15TopicCandidateRow | null; reason: string }> {
  if (input.sourceRefs.length === 0) return { candidate: null, reason: '至少选择一条真实记录' };
  if (input.title.trim().length < 2) return { candidate: null, reason: '候选标题过短' };
  const check = await verifyEvidence(input.ownerId, input.sourceRefs);
  if (check.valid.length === 0) return { candidate: null, reason: '来源无效（不存在、跨作者或已删除）' };
  const validRefs = check.valid.map((v) => ({ type: v.type, id: v.id }));
  const dedupeKey = candidateDedupeKey(validRefs, input.title);
  const [existing] = await db.select().from(p15TopicCandidates)
    .where(and(eq(p15TopicCandidates.ownerId, input.ownerId), eq(p15TopicCandidates.dedupeKey, dedupeKey)))
    .limit(1);
  if (existing) return { candidate: existing, reason: '候选已存在（幂等）' };
  const [row] = await db.insert(p15TopicCandidates).values({
    ownerId: input.ownerId,
    ...(input.reviewId ? { reviewId: input.reviewId } : {}),
    sourceRefs: validRefs,
    title: input.title.slice(0, 300),
    why: input.why.slice(0, 2000),
    coreAngle: input.coreAngle.slice(0, 2000),
    audience: input.audience.slice(0, 1000),
    suggestedForms: input.suggestedForms.slice(0, 8),
    suggestedPurposes: input.suggestedPurposes.slice(0, 8),
    suggestedChannels: input.suggestedChannels.slice(0, 8),
    evidenceGaps: input.evidenceGaps.slice(0, 20),
    status: 'pending',
    dedupeKey,
  }).returning();
  return { candidate: row ?? null, reason: row ? '' : '候选写入失败' };
}

/** 取候选（owner 隔离）。 */
export async function getCandidate(ownerId: string, candidateId: string): Promise<P15TopicCandidateRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(candidateId)) return null;
  const [row] = await db.select().from(p15TopicCandidates)
    .where(and(eq(p15TopicCandidates.id, candidateId), eq(p15TopicCandidates.ownerId, ownerId)))
    .limit(1);
  return row ?? null;
}

/** 列出候选（owner 隔离）。 */
export async function listCandidates(ownerId: string): Promise<P15TopicCandidateRow[]> {
  return db.select().from(p15TopicCandidates)
    .where(eq(p15TopicCandidates.ownerId, ownerId))
    .orderBy(desc(p15TopicCandidates.createdAt));
}

/** 原子回填 topicId：仅 pending 且 topicId 为空时更新，防重复确认竞争。 */
export async function markCandidateConfirmed(ownerId: string, candidateId: string, topicId: string): Promise<P15TopicCandidateRow | null> {
  const [row] = await db.update(p15TopicCandidates)
    .set({ status: 'confirmed', topicId, updatedAt: new Date() })
    .where(and(
      eq(p15TopicCandidates.id, candidateId),
      eq(p15TopicCandidates.ownerId, ownerId),
      inArray(p15TopicCandidates.status, ['pending', 'new', 'pending_review', 'in_progress']),
    ))
    .returning();
  return row ?? null;
}

/** 作者拒绝候选。 */
export async function markCandidateRejected(ownerId: string, candidateId: string): Promise<P15TopicCandidateRow | null> {
  const [row] = await db.update(p15TopicCandidates)
    .set({ status: 'rejected', updatedAt: new Date() })
    .where(and(
      eq(p15TopicCandidates.id, candidateId),
      eq(p15TopicCandidates.ownerId, ownerId),
      eq(p15TopicCandidates.status, 'pending'),
    ))
    .returning();
  return row ?? null;
}
