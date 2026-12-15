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

export class CandidateTransitionError extends Error {
  constructor(message = '当前候选状态不允许这个操作') {
    super(message);
    this.name = 'CandidateTransitionError';
  }
}

/** P16 §2.9 状态转换表：未定稿状态可作者处置；已进入创作/终态的不可随意覆盖。 */
const OPEN_STATUSES = new Set(['new', 'pending', 'pending_review', 'snoozed']);
const ACTION_ALLOWED: Record<string, (status: string, input: { topicId?: string; mergedInto?: string }) => boolean> = {
  // 修改：仅未定稿且非已完成；文字修订不改变决策状态。
  modify: (s) => OPEN_STATUSES.has(s),
  accept: (s) => OPEN_STATUSES.has(s),
  snooze: (s) => OPEN_STATUSES.has(s),
  reject: (s) => OPEN_STATUSES.has(s),
  // 合并：未定稿候选可被合并；被合并候选不能再次合并。
  merge: (s) => OPEN_STATUSES.has(s),
  // 深挖：活动候选与已采用候选都可继续深挖，只记事件不改状态。
  deep_dig: (s) => s !== 'merged' && s !== 'rejected',
  // 转正式选题：confirmTopicCandidate 会先把候选置为 confirmed 并回填 topicId，
  // 随后本层写作者操作事件；已确认/进行中的候选重复点击属于幂等重放，不能拒绝。
  to_topic: (s, i) => Boolean(i.topicId)
    && (OPEN_STATUSES.has(s) || s === 'accepted' || s === 'confirmed' || s === 'in_progress'),
};

function assertTransition(action: string, status: string, input: { topicId?: string; mergedInto?: string }): void {
  const allow = ACTION_ALLOWED[action];
  if (!allow || !allow(status, input)) {
    throw new CandidateTransitionError(`当前状态「${status}」不允许「${action}」操作`);
  }
}

/** 作者已表态的状态：新扫描不得自动复活/覆盖。 */
const LOCKED_STATUSES = new Set(['rejected', 'confirmed', 'accepted', 'merged', 'in_progress', 'completed']);

/**
 * P16 保存一轮发现（§2.4/§2.5）：
 * - 主题身份与证据集分离：先按 themeKey（核心问题语义骨架）匹配已有候选，
 *   匹配到则更新证据/缺口/版本，不新建重复候选；dedupeKey 仅作兜底与兼容。
 * - 完整持久化 origin/modelStatus/degradedReason/quality/addedValue/lineage。
 * - 六类来源统一进 lineage 与 p157CandidateSources；sourceRefs 保持 P15 五类兼容视图。
 */
export async function saveDiscoveryCandidates(
  ownerId: string,
  candidates: DiscoveryCandidate[],
  meta: {
    runId?: string | undefined; jobId?: string | undefined; promptVersion?: string | undefined;
    modelStatus?: DiscoveryCandidate['modelStatus'] | undefined; degradedReason?: string | undefined;
  },
): Promise<{ created: number; updated: number }> {
  let created = 0;
  let updated = 0;
  await db.transaction(async (tx) => {
    // 一次性加载本 owner 的候选身份索引，避免逐条查库。
    const existing = await tx.select({
      id: p15TopicCandidates.id,
      status: p15TopicCandidates.status,
      dedupeKey: p15TopicCandidates.dedupeKey,
      themeKey: p15TopicCandidates.themeKey,
      coreQuestion: p15TopicCandidates.coreQuestion,
      origin: p15TopicCandidates.origin,
    }).from(p15TopicCandidates).where(eq(p15TopicCandidates.ownerId, ownerId));

    const byTheme = new Map(existing.filter((r) => r.themeKey).map((r) => [r.themeKey, r]));
    const byDedupe = new Map(existing.map((r) => [r.dedupeKey, r]));

    for (const raw of candidates) {
      // 兼容旧调用方/测试造数：新字段缺失时按来源与规则兜底，不假设一定存在。
      const c: DiscoveryCandidate = {
        ...raw,
        // 旧调用方/测试造数无 themeKey 时以 dedupeKey 兜底，保持显式不同键的候选彼此独立。
        themeKey: raw.themeKey || raw.dedupeKey,
        quality: raw.quality ?? [],
        addedValue: raw.addedValue ?? '',
        modelStatus: raw.modelStatus ?? 'rule',
        degradedReason: raw.degradedReason ?? '',
        lineage: raw.lineage ?? raw.evidence.map((e) => ({ type: e.type, id: e.id, relation: e.relation })),
      };
      // P15 兼容视图：只放五类已知来源；完整 lineage 单独存 jsonb。
      const refs = c.evidence
        .filter((e): e is typeof e & { type: P15EvidenceRef['type'] } =>
          ['daily_entry', 'idea_card', 'topic', 'writing_output', 'knowledge_source'].includes(e.type))
        .map((e) => ({ type: e.type, id: e.id, excerpt: e.excerpt }));
      const lineage = c.lineage.length > 0
        ? c.lineage
        : c.evidence.map((e) => ({ type: e.type, id: e.id, relation: e.relation }));

      // 主题身份键匹配：同主题同角度跨扫描更新；同问题不同角度 = 独立选题，不误合并。
      // 旧数据无 themeKey 时以 dedupeKey 为键，保持历史候选各自独立。
      const match = byTheme.get(c.themeKey) ?? byDedupe.get(c.dedupeKey);
      const locked = match && LOCKED_STATUSES.has(match.status);
      const shouldUpdate = match && !locked;

      let candidateId: string;
      let action: 'discovered' | 'evidence_updated' | 'angle_updated';
      if (shouldUpdate) {
        candidateId = match.id;
        // 新角度：同一主题身份、核心问题不同 → 记 angle_updated，否则 evidence_updated。
        const questionDiffers = normalizeKey(match.coreQuestion) !== normalizeKey(c.coreQuestion);
        action = questionDiffers ? 'angle_updated' : 'evidence_updated';
        await tx.update(p15TopicCandidates).set({
          sourceRefs: refs,
          gapsJson: c.gaps,
          materialSufficiency: c.materialSufficiency,
          qualityJson: c.quality,
          addedValue: c.addedValue,
          lineageJson: lineage,
          origin: c.origin === 'ai' || match.origin === 'ai' ? 'mixed' : c.origin,
          modelStatus: meta.modelStatus ?? c.modelStatus,
          degradedReason: meta.degradedReason ?? c.degradedReason,
          updatedAt: new Date(),
        }).where(and(eq(p15TopicCandidates.id, candidateId), eq(p15TopicCandidates.ownerId, ownerId)));
        await tx.execute(sqlIncVersion(candidateId, ownerId));
        updated += 1;
      } else {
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
          themeKey: c.themeKey,
          dedupeKey: c.dedupeKey,
          origin: c.origin,
          modelStatus: meta.modelStatus ?? c.modelStatus,
          degradedReason: meta.degradedReason ?? c.degradedReason,
          qualityJson: c.quality,
          addedValue: c.addedValue,
          lineageJson: c.lineage,
          promptVersion: meta.promptVersion ?? c.origin,
          ...(meta.runId ? { runId: meta.runId } : {}),
          ...(meta.jobId ? { jobId: meta.jobId } : {}),
        }).onConflictDoNothing().returning({ id: p15TopicCandidates.id });
        if (!inserted) continue;
        candidateId = inserted.id;
        created += 1;
        action = 'discovered';
      }

      if (!shouldUpdate) {
        // 新插入的候选也建立 identity 索引，供本轮后续候选语义匹配。
        byTheme.set(c.themeKey, { id: candidateId, status: 'new', dedupeKey: c.dedupeKey, themeKey: c.themeKey, coreQuestion: c.coreQuestion, origin: c.origin });
      }

      for (const e of c.evidence) {
        await tx.insert(p157CandidateSources).values({
          ownerId,
          candidateId,
          sourceType: e.type,
          sourceId: e.id,
          excerpt: e.excerpt.slice(0, 400),
          relation: e.relation,
        }).onConflictDoNothing();
      }
      await tx.insert(p157CandidateEvents).values({
        ownerId,
        candidateId,
        action,
        actor: 'system',
        payloadJson: { origin: c.origin, evidenceCount: c.evidence.length, modelStatus: meta.modelStatus ?? c.modelStatus, themeKey: c.themeKey },
        requestKey: `${meta.runId ?? meta.jobId ?? 'manual'}:${c.themeKey}:${action}`,
      }).onConflictDoNothing();
    }
  });
  return { created, updated };
}

function normalizeKey(value: string): string {
  return value.replace(/[\s，。、：:？?「」『』]/g, '').trim().toLowerCase();
}

function sqlIncVersion(candidateId: string, ownerId: string) {
  return sql`update p15_topic_candidates set version = version + 1 where id = ${candidateId} and owner_id = ${ownerId}`;
}

/**
 * P16 列表（§2.5#5）：筛选下推到 SQL 后再分页/limit，不再先取 50 条内存过滤。
 * sourceType 走 p157CandidateSources 关联表（含 thought_insight），不再只看 sourceRefs 的 5 类视图。
 */
export async function listDiscoveryCandidates(ownerId: string, filters: {
  status?: string | undefined;
  opportunityType?: string | undefined;
  sourceType?: string | undefined;
  limit?: number | undefined;
  cursor?: string | undefined;
} = {}) {
  const conds = [eq(p15TopicCandidates.ownerId, ownerId)];
  if (filters.status) conds.push(eq(p15TopicCandidates.status, filters.status));
  // jsonb 数组包含字符串：opportunity_types ? 'xxx'
  if (filters.opportunityType) {
    conds.push(sql`${p15TopicCandidates.opportunityTypes} ? ${filters.opportunityType}`);
  }
  // 来源类型：EXISTS 子查询，覆盖全部六类来源关联。
  if (filters.sourceType) {
    conds.push(sql`exists (select 1 from ${p157CandidateSources} s
      where s.owner_id = ${p15TopicCandidates.ownerId}
        and s.candidate_id = ${p15TopicCandidates.id}
        and s.source_type = ${filters.sourceType})`);
  }
  if (filters.cursor && /^[0-9a-f-]{36}$/i.test(filters.cursor)) {
    conds.push(sql`${p15TopicCandidates.createdAt} < (select created_at from ${p15TopicCandidates} c where c.id = ${filters.cursor} and c.owner_id = ${ownerId})`);
  }
  return db.select().from(p15TopicCandidates)
    .where(and(...conds))
    .orderBy(desc(p15TopicCandidates.createdAt))
    .limit(Math.min(100, Math.max(1, filters.limit ?? 50)));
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
    // §2.9：非法状态转换明确拒绝，不静默更新。
    assertTransition(input.action, candidate.status, {
      ...(input.topicId ? { topicId: input.topicId } : {}),
      ...(input.mergedInto ? { mergedInto: input.mergedInto } : {}),
    });
    const patch: Partial<typeof p15TopicCandidates.$inferInsert> = { updatedAt: new Date() };
    if (input.status) patch.status = input.status;
    if (input.title) patch.title = input.title.slice(0, 300);
    if (input.angle) patch.angle = input.angle.slice(0, 2000);
    if (input.note !== undefined) patch.authorNote = input.note.slice(0, 1000);
    if (input.mergedInto) { patch.mergedInto = input.mergedInto; patch.status = 'merged'; }
    if (input.topicId) {
      patch.topicId = input.topicId;
      // 幂等重放不改已确认/创作中的决策态；只有首次从未定稿转入时才置 in_progress。
      if (candidate.status !== 'confirmed' && candidate.status !== 'in_progress') {
        patch.status = 'in_progress';
      }
    }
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
    const [primary] = await tx.select({ id: p15TopicCandidates.id, status: p15TopicCandidates.status }).from(p15TopicCandidates)
      .where(and(eq(p15TopicCandidates.id, input.primaryId), eq(p15TopicCandidates.ownerId, input.ownerId)))
      .limit(1);
    if (!primary) return false;
    // 合并请求幂等：同一 requestKey 已处理直接返回成功。
    const [prior] = await tx.select({ id: p157CandidateEvents.id }).from(p157CandidateEvents)
      .where(and(eq(p157CandidateEvents.ownerId, input.ownerId), eq(p157CandidateEvents.requestKey, `${input.requestKey}:primary`)))
      .limit(1);
    if (prior) return true;
    const uniqueIds = [...new Set(input.duplicateIds)];
    const rows = await tx.select({ id: p15TopicCandidates.id, status: p15TopicCandidates.status }).from(p15TopicCandidates)
      .where(and(eq(p15TopicCandidates.ownerId, input.ownerId), inArray(p15TopicCandidates.id, uniqueIds)));
    // §2.9#4：任一 duplicateId 越权/不存在/已终态 → 整笔拒绝，不部分成功。
    if (rows.length !== uniqueIds.length) return false;
    if (rows.some((r) => !OPEN_STATUSES.has(r.status))) return false;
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
        payloadJson: { mergedInto: input.primaryId, mergedSources: sources.map((s) => ({ type: s.sourceType, id: s.sourceId })) },
        requestKey: `${input.requestKey}:${row.id}`,
      }).onConflictDoNothing();
    }
    // 主候选也写事件（§2.9#5），携带被合并 id 与合并前版本，历史可追溯。
    await tx.insert(p157CandidateEvents).values({
      ownerId: input.ownerId,
      candidateId: input.primaryId,
      action: 'merge_primary',
      actor: 'author',
      payloadJson: { mergedFrom: uniqueIds },
      requestKey: `${input.requestKey}:primary`,
    }).onConflictDoNothing();
    await tx.execute(sqlIncVersion(input.primaryId, input.ownerId));
    return true;
  });
  return merged;
}
