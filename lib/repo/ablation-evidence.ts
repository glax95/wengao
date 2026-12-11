import 'server-only';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  ablationConclusions,
  ablationProvenance,
  type AblationConclusionRow,
  type AblationExperimentRow,
  type AblationProvenanceRow,
  type WorkMetricRow,
} from '@/lib/db/schema';
import { assertOwnsProject } from '@/lib/repo/writing';
import {
  listExperiments,
  listRulePreferences,
  listVersions,
  requireExperiment,
} from '@/lib/repo/ablation';
import { getWork, listWorkMetrics } from '@/lib/repo/growth';

/**
 * P6-3 消融溯源与结论仓储。
 * provenance 一实验一条只读审计，不改变 P5 apply/restore 的 CAS；
 * conclusion 是独立证据状态，只前进不后退，不写 decidedVariant / rule_preferences。
 */

async function requireProject(ownerId: string, projectId: string): Promise<void> {
  const owns = await assertOwnsProject(ownerId, projectId);
  if (!owns) throw new Error('找不到这本稿子');
}

export const CONCLUSION_ORDER = ['pending', 'preliminary', 'supported', 'long_term'] as const;
export type ConclusionStatus = (typeof CONCLUSION_ORDER)[number];

/** 判断字符串是否为合法结论状态。 */
export function isConclusionStatus(v: string): v is ConclusionStatus {
  return (CONCLUSION_ORDER as readonly string[]).includes(v);
}

/* --------------------------- 溯源 --------------------------- */

/** 原子写入一实验一条的溯源审计；三元组归属校验，不碰实验 CAS。 */
export async function putProvenance(input: {
  ownerId: string;
  projectId: string;
  experimentId: string;
  ruleId: string;
  model: string;
  provider: string;
  promptHash: string;
  params?: Record<string, unknown>;
  ruleBefore?: Record<string, unknown>;
  ruleAfter?: Record<string, unknown>;
  conditions?: Record<string, unknown>;
  generationStatus: string;
}): Promise<AblationProvenanceRow> {
  // experimentId 必须三元组归属校验，否则同 owner 跨项目可把溯源改到别的项目。
  await requireExperiment(input.ownerId, input.projectId, input.experimentId);
  // 一实验一条：原子 upsert，并发写同一实验不抛唯一键冲突（只写审计表，不碰实验 CAS）。
  const [row] = await db
    .insert(ablationProvenance)
    .values({
      ownerId: input.ownerId,
      projectId: input.projectId,
      experimentId: input.experimentId,
      ruleId: input.ruleId,
      model: input.model,
      provider: input.provider,
      promptHash: input.promptHash,
      params: input.params ?? {},
      ruleBefore: input.ruleBefore ?? {},
      ruleAfter: input.ruleAfter ?? {},
      conditions: input.conditions ?? {},
      generationStatus: input.generationStatus,
    })
    .onConflictDoUpdate({
      target: [ablationProvenance.experimentId, ablationProvenance.ownerId],
      set: {
        projectId: input.projectId,
        ruleId: input.ruleId,
        model: input.model,
        provider: input.provider,
        promptHash: input.promptHash,
        params: input.params ?? {},
        ruleBefore: input.ruleBefore ?? {},
        ruleAfter: input.ruleAfter ?? {},
        conditions: input.conditions ?? {},
        generationStatus: input.generationStatus,
      },
      // 只在同 owner 的同实验上覆盖，避免跨 owner 命中唯一键后误改。
      where: and(
        eq(ablationProvenance.ownerId, input.ownerId),
        eq(ablationProvenance.projectId, input.projectId),
      ) ?? sql`false`,
    })
    .returning();
  if (!row) throw new Error('溯源写入失败');
  return row;
}

/** 读取某实验的溯源；跨 owner 返回 null，不泄漏他人实验信息。 */
export async function getProvenance(
  ownerId: string,
  projectId: string,
  experimentId: string,
): Promise<AblationProvenanceRow | null> {
  await requireProject(ownerId, projectId);
  const [row] = await db
    .select()
    .from(ablationProvenance)
    .where(
      and(
        eq(ablationProvenance.experimentId, experimentId),
        eq(ablationProvenance.projectId, projectId),
        eq(ablationProvenance.ownerId, ownerId),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * P6.1 实验完整性：A/B 两版齐全、B 成功且带溯源、非多变量的实验才可推进结论。
 * 放在仓储审计层，路由的 complete/preference 与结论汇总共用同一判定，避免两处口径漂移。
 * 旧 done 实验不回填、不自动补票。
 */
export async function incompleteExperimentReason(
  ownerId: string,
  projectId: string,
  exp: AblationExperimentRow,
): Promise<string | null> {
  if (exp.multiVariable) return '多变量实验不可归因，不能作为有效结论';
  const [versions, provenance] = await Promise.all([
    listVersions(ownerId, projectId, exp.id),
    getProvenance(ownerId, projectId, exp.id),
  ]);
  const a = versions.find((v) => v.variant === 'A');
  const b = versions.find((v) => v.variant === 'B');
  if (!a?.body.trim() || !b?.body.trim()) return '还没有完整的 A/B 两版';
  if (!Array.isArray(b.trace) || b.trace.length === 0) return 'B 版没有可溯源的素材，不能当作成功生成';
  if (!provenance || provenance.generationStatus !== 'ok' || !provenance.promptHash.trim()) {
    return '本实验没有完整的生成溯源，不能推进结论';
  }
  return null;
}

/**
 * 路由与回归共用的结论汇总：只数完整的非多变量实验，以及挂在完整实验上的明确偏好。
 * 旧 done / 缺 B / 缺溯源的实验不补票；返回计数供回归断言。
 */
export async function syncAblationConclusion(
  ownerId: string,
  projectId: string,
  ruleId: string,
): Promise<{ doneExperiments: number; nonMultiVariableDone: number; explicitPreferences: number }> {
  const [experiments, preferences] = await Promise.all([
    listExperiments(ownerId, projectId, ruleId),
    listRulePreferences(ownerId, projectId),
  ]);
  const done = experiments.filter((e) => e.status === 'done');
  const flags = await Promise.all(done.map((e) => incompleteExperimentReason(ownerId, projectId, e)));
  const completeIds = new Set(done.filter((_, i) => flags[i] === null).map((e) => e.id));
  const completeDone = done.filter((e) => completeIds.has(e.id));
  const nonMultiVariableDone = completeDone.filter((e) => !e.multiVariable).length;
  const explicitPreferences = preferences.filter(
    (p) => p.ruleId === ruleId
      && (p.preference === 'keep' || p.preference === 'drop')
      && p.experimentId && completeIds.has(p.experimentId),
  ).length;
  await refreshConclusionFromEvidence({
    ownerId,
    projectId,
    ruleId,
    doneExperiments: completeDone.length,
    nonMultiVariableDone,
    explicitPreferences,
  });
  return {
    doneExperiments: completeDone.length,
    nonMultiVariableDone,
    explicitPreferences,
  };
}

/**
 * 按真实实验/偏好证据重算并推进结论状态；不直接改 decidedVariant 或偏好表。
 * 证据数 = 非多变量且已完成的实验数 + 明确偏好（keep/drop）的实验数。
 * 一次完成只到 preliminary；多次实验与长期偏好才升到 supported/long_term。
 */
export async function refreshConclusionFromEvidence(input: {
  ownerId: string;
  projectId: string;
  ruleId: string;
  doneExperiments: number;
  nonMultiVariableDone: number;
  explicitPreferences: number;
}): Promise<AblationConclusionRow> {
  const evidenceCount = input.nonMultiVariableDone + input.explicitPreferences;
  return advanceConclusion({
    ownerId: input.ownerId,
    projectId: input.projectId,
    ruleId: input.ruleId,
    evidenceCount,
    summary:
      evidenceCount === 0
        ? '暂无可用于结论的实验证据。'
        : `已有 ${input.doneExperiments} 次完成实验、${input.explicitPreferences} 次明确偏好；结论仍需长期观察。`,
  });
}

/* --------------------------- 结论状态 --------------------------- */

/**
 * 按证据数推进结论状态，只升不降。
 * evidenceCount 取传入值（调用方由真实实验与偏好证据计算），不伪造。
 * 单次实验只到 pending 或 preliminary；supported/long_term 需调用方给足证据数。
 */
export async function advanceConclusion(input: {
  ownerId: string;
  projectId: string;
  ruleId: string;
  evidenceCount: number;
  summary?: string;
}): Promise<AblationConclusionRow> {
  await requireProject(input.ownerId, input.projectId);
  if (!Number.isInteger(input.evidenceCount) || input.evidenceCount < 0) {
    throw new Error('证据数不合法');
  }
  const count = input.evidenceCount;
  // 状态阈值：1→preliminary, 3→supported, 6→long_term；0→pending。
  const target: ConclusionStatus =
    count >= 6 ? 'long_term' : count >= 3 ? 'supported' : count >= 1 ? 'preliminary' : 'pending';
  const targetIdx = CONCLUSION_ORDER.indexOf(target);
  // 原子 upsert：并发下不会双插撞主键；CAST status 为序号取 max 保证只升不降。
  // evidence_count 用 SQL greatest，避免 JS 先读旧值被并发覆盖而回退。
  const currentSeq = sql`(CASE ${ablationConclusions.status} WHEN 'pending' THEN 0 WHEN 'preliminary' THEN 1 WHEN 'supported' THEN 2 WHEN 'long_term' THEN 3 ELSE 0 END)`;
  const [row] = await db
    .insert(ablationConclusions)
    .values({
      ownerId: input.ownerId,
      projectId: input.projectId,
      ruleId: input.ruleId,
      status: target,
      evidenceCount: count,
      summary: (input.summary ?? '').slice(0, 2000),
    })
    .onConflictDoUpdate({
      target: [ablationConclusions.ownerId, ablationConclusions.projectId, ablationConclusions.ruleId],
      set: {
        // 只在目标序号更高时升级，否则保留原状态；SQL 层原子比较，无读改写竞态。
        status: sql`CASE WHEN ${currentSeq} < ${targetIdx}
          THEN ${target} ELSE ${ablationConclusions.status} END`,
        evidenceCount: sql`greatest(${ablationConclusions.evidenceCount}, ${count})`,
        ...(input.summary !== undefined
          ? { summary: sql`CASE WHEN length(${input.summary.slice(0, 2000)}) > 0 THEN ${input.summary.slice(0, 2000)} ELSE ${ablationConclusions.summary} END` }
          : {}),
        updatedAt: new Date(),
      },
    })
    .returning();
  if (!row) throw new Error('结论写入失败');
  return row;
}

/** 读取一作者一书一规则的结论状态；不存在返回 null。 */
export async function getConclusion(
  ownerId: string,
  projectId: string,
  ruleId: string,
): Promise<AblationConclusionRow | null> {
  await requireProject(ownerId, projectId);
  const [row] = await db
    .select()
    .from(ablationConclusions)
    .where(
      and(
        eq(ablationConclusions.ownerId, ownerId),
        eq(ablationConclusions.projectId, projectId),
        eq(ablationConclusions.ruleId, ruleId),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * P6.1 传播指标范围：只取实验关联的那一件作品的真实指标。
 * 未关联、跨项目或越权都返回空，不混入同项目其它作品。
 */
export async function reachMetricsForExperiment(
  ownerId: string,
  projectId: string,
  exp: AblationExperimentRow,
): Promise<{ workId: string | null; metrics: WorkMetricRow[] }> {
  if (!exp.workId) return { workId: null, metrics: [] };
  const work = await getWork(ownerId, exp.workId).catch(() => null);
  if (!work || work.projectId !== projectId) return { workId: exp.workId, metrics: [] };
  return { workId: exp.workId, metrics: await listWorkMetrics(ownerId, work.id) };
}

/** 列出某本书所有规则的结论状态。 */
export async function listConclusions(
  ownerId: string,
  projectId: string,
): Promise<AblationConclusionRow[]> {
  await requireProject(ownerId, projectId);
  return db
    .select()
    .from(ablationConclusions)
    .where(
      and(
        eq(ablationConclusions.ownerId, ownerId),
        eq(ablationConclusions.projectId, projectId),
      ),
    );
}
