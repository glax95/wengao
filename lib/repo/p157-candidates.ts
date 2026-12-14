import 'server-only';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { p157CandidateEvents, p157CandidateSources, p15TopicCandidates, type P15EvidenceRef } from '@/lib/db/schema';
import type { DiscoveryCandidate } from '@/lib/p157/types';

/** P15.7B 选题候选仓储：候选是派生数据，作者确认前不进正式选题/任务。 */

export class CandidateAccessError extends Error {
  constructor(message = '候选不存在或无权访问') {
    super(message);
    this.name = 'CandidateAccessError';
  }
}

/** 保存一轮发现：新候选插入，同键候选只更新素材与版本，作者已拒绝/采用的决定不覆盖。 */
export async function saveDiscoveryCandidates(
  ownerId: string,
  candidates: DiscoveryCandidate[],
  meta: { runId?: string | undefined; jobId?: string | undefined; promptVersion?: string | undefined },
): Promise<{ created: number; updated: number }> {
  let created = 0;
  let updated = 0;
  await db.transaction(async (tx) => {
    for (const c of candidates) {
      const refs = c.evidence
        .filter((e): e is typeof e & { type: P15EvidenceRef['type'] } =>
          ['daily_entry', 'idea_card', 'topic', 'writing_output', 'knowledge_source'].includes(e.type))
        .map((e) => ({ type: e.type, id: e.id, excerpt: e.excerpt }));
      const [inserted] = await tx.insert(p15TopicCandidates).values({
        ownerId,
        title: c.title.slice(0, 300),
        why: c.discoveryReason.slice(0, 2000),
        coreAngle: c.angle.slice(0, 2000),
        coreQuestion: c.coreQuestion.slice(0, 500),
        audience: c.oneLine.slice(0, 300),
        opportunityTypes: c.opportunityTypes,
        discoveryReason: c.discoveryReason.slice(0, 2000),
        sourceRelation: c.evidence[0]?.relation ?? '可能关联',
        materialSufficiency: c.materialSufficiency,
        gapsJson: c.gaps,
        sourceRefs: refs,
        status: 'new',
        dedupeKey: c.dedupeKey,
        promptVersion: meta.promptVersion ?? c.origin,
        ...(meta.runId ? { runId: meta.runId } : {}),
        ...(meta.jobId ? { jobId: meta.jobId } : {}),
      }).onConflictDoNothing().returning({ id: p15TopicCandidates.id, status: p15TopicCandidates.status });

      const existingRows = inserted ? [] : await tx.select({ id: p15TopicCandidates.id, status: p15TopicCandidates.status })
        .from(p15TopicCandidates)
        .where(and(eq(p15TopicCandidates.ownerId, ownerId), eq(p15TopicCandidates.dedupeKey, c.dedupeKey)))
        .limit(1);
      const candidateId = inserted?.id ?? existingRows[0]?.id;
      const candidateStatus = inserted?.status ?? existingRows[0]?.status;
      if (!candidateId) continue;
      if (inserted) {
        created += 1;
      } else if (candidateStatus !== 'rejected' && candidateStatus !== 'confirmed' && candidateStatus !== 'accepted' && candidateStatus !== 'merged') {
        // 新素材只补充证据与版本，不把作者暂缓/拒绝的候选擅自复活。
        await tx.update(p15TopicCandidates)
          .set({
            sourceRefs: refs,
            gapsJson: c.gaps,
            materialSufficiency: c.materialSufficiency,
            updatedAt: new Date(),
          })
          .where(and(eq(p15TopicCandidates.id, candidateId), eq(p15TopicCandidates.ownerId, ownerId)));
        await tx.execute(sqlIncVersion(candidateId, ownerId));
        updated += 1;
      }

      for (const e of c.evidence) {
        await tx.insert(p157CandidateSources).values({
          ownerId,
          candidateId: candidateId,
          sourceType: e.type,
          sourceId: e.id,
          excerpt: e.excerpt.slice(0, 400),
          relation: e.relation,
        }).onConflictDoNothing();
      }
      await tx.insert(p157CandidateEvents).values({
        ownerId,
        candidateId: candidateId,
        action: inserted ? 'discovered' : 'evidence_updated',
        actor: 'system',
        payloadJson: { origin: c.origin, evidenceCount: c.evidence.length },
        requestKey: `${meta.runId ?? meta.jobId ?? 'manual'}:${c.dedupeKey}:${inserted ? 'new' : 'update'}`,
      }).onConflictDoNothing();
    }
  });
  return { created, updated };
}

function sqlIncVersion(candidateId: string, ownerId: string) {
  return sql`update p15_topic_candidates set version = version + 1 where id = ${candidateId} and owner_id = ${ownerId}`;
}

/** 列表：owner 隔离，支持状态/类型/来源类型筛选；详细证据在详情页读取。 */
export async function listDiscoveryCandidates(ownerId: string, filters: {
  status?: string | undefined;
  opportunityType?: string | undefined;
  sourceType?: string | undefined;
  limit?: number | undefined;
} = {}) {
  const conds = [eq(p15TopicCandidates.ownerId, ownerId)];
  if (filters.status) conds.push(eq(p15TopicCandidates.status, filters.status));
  const rows = await db.select().from(p15TopicCandidates)
    .where(and(...conds))
    .orderBy(desc(p15TopicCandidates.createdAt))
    .limit(Math.min(100, Math.max(1, filters.limit ?? 50)));
  return rows.filter((r) => {
    if (filters.opportunityType && !r.opportunityTypes.includes(filters.opportunityType)) return false;
    if (filters.sourceType && !r.sourceRefs.some((s) => s.type === filters.sourceType)) return false;
    return true;
  });
}

/** 详情：候选 + 来源关联 + 事件历史，owner 三重隔离。 */
export async function getDiscoveryCandidate(ownerId: string, candidateId: string) {
  const [candidate] = await db.select().from(p15TopicCandidates)
    .where(and(eq(p15TopicCandidates.id, candidateId), eq(p15TopicCandidates.ownerId, ownerId)))
    .limit(1);
  if (!candidate) return null;
  const [sources, events] = await Promise.all([
    db.select().from(p157CandidateSources)
      .where(and(eq(p157CandidateSources.ownerId, ownerId), eq(p157CandidateSources.candidateId, candidateId)))
      .orderBy(desc(p157CandidateSources.createdAt)),
    db.select().from(p157CandidateEvents)
      .where(and(eq(p157CandidateEvents.ownerId, ownerId), eq(p157CandidateEvents.candidateId, candidateId)))
      .orderBy(desc(p157CandidateEvents.createdAt)),
  ]);
  return { candidate, sources, events };
}

/** 作者操作：状态/文字修订 + 事件写入同事务，request_key 保证重复点击幂等。 */
export async function actOnCandidate(input: {
  ownerId: string;
  candidateId: string;
  action: 'modify' | 'accept' | 'snooze' | 'reject' | 'merge' | 'deep_dig' | 'to_topic';
  status?: string | undefined;
  title?: string | undefined;
  angle?: string | undefined;
  note?: string | undefined;
  mergedInto?: string | undefined;
  requestKey: string;
  topicId?: string | undefined;
}): Promise<{ candidate: typeof p15TopicCandidates.$inferSelect; reused: boolean } | null> {
  return db.transaction(async (tx) => {
    const [prior] = await tx.select().from(p157CandidateEvents)
      .where(and(eq(p157CandidateEvents.ownerId, input.ownerId), eq(p157CandidateEvents.requestKey, input.requestKey)))
      .limit(1);
    const [candidate] = await tx.select().from(p15TopicCandidates)
      .where(and(eq(p15TopicCandidates.id, input.candidateId), eq(p15TopicCandidates.ownerId, input.ownerId)))
      .limit(1);
    if (!candidate) return null;
    if (prior) return { candidate, reused: true };
    const patch: Partial<typeof p15TopicCandidates.$inferInsert> = { updatedAt: new Date() };
    if (input.status) patch.status = input.status;
    if (input.title) patch.title = input.title.slice(0, 300);
    if (input.angle) patch.angle = input.angle.slice(0, 2000);
    if (input.note !== undefined) patch.authorNote = input.note.slice(0, 1000);
    if (input.mergedInto) { patch.mergedInto = input.mergedInto; patch.status = 'merged'; }
    if (input.topicId) { patch.topicId = input.topicId; patch.status = 'in_progress'; }
    const [updated] = await tx.update(p15TopicCandidates).set(patch)
      .where(and(eq(p15TopicCandidates.id, input.candidateId), eq(p15TopicCandidates.ownerId, input.ownerId)))
      .returning();
    if (!updated) return null;
    await tx.insert(p157CandidateEvents).values({
      ownerId: input.ownerId,
      candidateId: input.candidateId,
      action: input.action,
      actor: 'author',
      payloadJson: { status: input.status ?? null, note: input.note ?? '', topicId: input.topicId ?? null },
      requestKey: input.requestKey,
    });
    return { candidate: updated, reused: false };
  });
}

/** AI 建议合并，但只有作者显式确认后调用；被合并候选保留并可追溯。 */
export async function confirmMerge(input: {
  ownerId: string;
  primaryId: string;
  duplicateIds: string[];
  requestKey: string;
}): Promise<boolean> {
  if (input.duplicateIds.length === 0 || input.duplicateIds.includes(input.primaryId)) return false;
  const merged = await db.transaction(async (tx) => {
    const [primary] = await tx.select({ id: p15TopicCandidates.id }).from(p15TopicCandidates)
      .where(and(eq(p15TopicCandidates.id, input.primaryId), eq(p15TopicCandidates.ownerId, input.ownerId)))
      .limit(1);
    if (!primary) return false;
    const rows = await tx.select({ id: p15TopicCandidates.id }).from(p15TopicCandidates)
      .where(and(eq(p15TopicCandidates.ownerId, input.ownerId), inArray(p15TopicCandidates.id, input.duplicateIds)))
      .limit(input.duplicateIds.length);
    for (const row of rows) {
      const sources = await tx.select().from(p157CandidateSources)
        .where(and(eq(p157CandidateSources.ownerId, input.ownerId), eq(p157CandidateSources.candidateId, row.id)));
      for (const s of sources) {
        await tx.insert(p157CandidateSources).values({
          ownerId: input.ownerId,
          candidateId: input.primaryId,
          sourceType: s.sourceType,
          sourceId: s.sourceId,
          excerpt: s.excerpt,
          relation: s.relation,
        }).onConflictDoNothing();
      }
      await tx.update(p15TopicCandidates)
        .set({ status: 'merged', mergedInto: input.primaryId, updatedAt: new Date() })
        .where(and(eq(p15TopicCandidates.id, row.id), eq(p15TopicCandidates.ownerId, input.ownerId)));
      await tx.insert(p157CandidateEvents).values({
        ownerId: input.ownerId,
        candidateId: row.id,
        action: 'merge',
        actor: 'author',
        payloadJson: { mergedInto: input.primaryId },
        requestKey: `${input.requestKey}:${row.id}`,
      }).onConflictDoNothing();
    }
    return true;
  });
  return merged;
}
