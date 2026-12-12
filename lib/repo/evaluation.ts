import 'server-only';
import { and, desc, eq, isNull, or } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  ablationExperiments,
  blindReviews,
  evaluationResults,
  evaluationRubrics,
  outputBlocks,
  resolvedProfileSnapshots,
  writingOutputs,
  type AblationExperimentRow,
  type BlindReviewRow,
  type EvaluationResultRow,
  type EvaluationRubricRow,
} from '@/lib/db/schema';
import { assertOwnsProject } from '@/lib/repo/writing';
import {
  RUBRIC_SEEDS,
  RUBRIC_VERSION,
  blindReviewNote,
  criterionLabel,
  isBlindSampleSufficient,
  validateEvaluationInput,
  type EvaluationLevel,
  type EvaluationSource,
  type Verdict,
} from '@/lib/p11/evaluation';
import {
  validateExperimentType,
  type AblationCondition,
} from '@/lib/p11/ablation-types';

/**
 * P11.5 评价仓储：四层 Rubric 种子、逐项评价结果、配对盲评，以及多维消融实验扩列。
 *
 * 纪律：
 * - 一切读写都带 owner 条件；输出/块/快照/Rubric 逐项验归属，越权统一「找不到…」；
 * - 评价只逐项落 verdict + 证据，不写任何总分字段；
 * - 来源区分 ai / author / reader / platform：模型只能写 ai，平台数据只能人工录入；
 * - 旧表 ablation_evaluations 一行不动，仍由 lib/repo/ablation.ts 承载老 A/B 评价。
 */

export const NOT_FOUND_OUTPUT = '找不到该写作输出';
export const NOT_FOUND_PROJECT = '找不到这本稿子';

async function requireProject(ownerId: string, projectId: string): Promise<void> {
  if (!(await assertOwnsProject(ownerId, projectId))) throw new Error(NOT_FOUND_PROJECT);
}

async function requireOutput(ownerId: string, projectId: string, outputId: string) {
  const [row] = await db
    .select()
    .from(writingOutputs)
    .where(and(eq(writingOutputs.id, outputId), eq(writingOutputs.ownerId, ownerId)))
    .limit(1);
  if (!row || row.projectId !== projectId) throw new Error(NOT_FOUND_OUTPUT);
  return row;
}

async function requireRubric(ownerId: string, rubricId: string): Promise<EvaluationRubricRow> {
  const [row] = await db
    .select()
    .from(evaluationRubrics)
    .where(
      and(
        eq(evaluationRubrics.id, rubricId),
        or(eq(evaluationRubrics.ownerId, ownerId), isNull(evaluationRubrics.ownerId)),
      ),
    )
    .limit(1);
  if (!row) throw new Error('找不到这条评价准则');
  return row;
}

/** 首次按需种入作者级 Rubric；重复调用不重复写（唯一索引 + ON CONFLICT DO NOTHING）。 */
export async function ensureEvaluationRubrics(ownerId: string): Promise<EvaluationRubricRow[]> {
  await db
    .insert(evaluationRubrics)
    .values(
      RUBRIC_SEEDS.map((seed) => ({
        ownerId,
        level: seed.level,
        rubricKey: seed.rubricKey,
        criteriaJson: seed.criteria,
        version: 1,
      })),
    )
    .onConflictDoNothing();
  return listRubrics(ownerId);
}

/** 列出该作者可用 Rubric：作者级优先，缺的层级回退系统级；同 key 取最高版本。 */
export async function listRubrics(ownerId: string): Promise<EvaluationRubricRow[]> {
  const rows = await db
    .select()
    .from(evaluationRubrics)
    .where(or(eq(evaluationRubrics.ownerId, ownerId), isNull(evaluationRubrics.ownerId)))
    .orderBy(desc(evaluationRubrics.version));
  const picked = new Map<string, EvaluationRubricRow>();
  for (const row of rows) {
    const key = `${row.level}:${row.rubricKey}`;
    const existing = picked.get(key);
    // 版本降序遍历：先到者版本更高；同版本作者级覆盖系统级。
    if (!existing) picked.set(key, row);
    else if (!existing.ownerId && row.ownerId) picked.set(key, row);
  }
  return [...picked.values()].sort(
    (a, b) => a.level.localeCompare(b.level) || a.rubricKey.localeCompare(b.rubricKey),
  );
}

export type AddEvaluationResultInput = {
  ownerId: string;
  projectId: string;
  outputId: string;
  rubricId: string;
  criterionKey: string;
  source: EvaluationSource;
  verdict: Verdict;
  resultText?: string | undefined;
  evidenceRefs?: string[] | undefined;
  blockId?: string | null | undefined;
  snapshotId?: string | null | undefined;
  /** agent = 模型/系统写入；author = 作者在界面录入 */
  enteredBy: 'agent' | 'author';
};

/** 写入一条逐项评价；任何越权、伪造来源、总分写法都在这里被拒。 */
export async function addEvaluationResult(input: AddEvaluationResultInput): Promise<EvaluationResultRow> {
  await requireProject(input.ownerId, input.projectId);
  await requireOutput(input.ownerId, input.projectId, input.outputId);
  const rubric = await requireRubric(input.ownerId, input.rubricId);

  const criteria = rubric.criteriaJson ?? [];
  if (!criteria.some((c) => c.key === input.criterionKey)) throw new Error('这条准则不在已登记的 Rubric 里');

  if (input.blockId) {
    const [block] = await db
      .select({ id: outputBlocks.id })
      .from(outputBlocks)
      .where(
        and(
          eq(outputBlocks.id, input.blockId),
          eq(outputBlocks.ownerId, input.ownerId),
          eq(outputBlocks.outputId, input.outputId),
        ),
      )
      .limit(1);
    if (!block) throw new Error('找不到这个输出块');
  }

  if (input.snapshotId) {
    const [snapshot] = await db
      .select({ id: resolvedProfileSnapshots.id, outputId: resolvedProfileSnapshots.outputId })
      .from(resolvedProfileSnapshots)
      .where(
        and(
          eq(resolvedProfileSnapshots.id, input.snapshotId),
          eq(resolvedProfileSnapshots.ownerId, input.ownerId),
        ),
      )
      .limit(1);
    if (!snapshot) throw new Error('找不到这次生成的快照');
    if (snapshot.outputId && snapshot.outputId !== input.outputId) throw new Error('找不到这次生成的快照');
  }

  const level = rubric.level as EvaluationLevel;
  const error = validateEvaluationInput({
    level,
    rubricKey: rubric.rubricKey,
    criterionKey: input.criterionKey,
    source: input.source,
    verdict: input.verdict,
    resultText: input.resultText ?? '',
    evidenceRefs: input.evidenceRefs ?? [],
    enteredBy: input.enteredBy,
  });
  if (error) throw new Error(error);

  const rows = await db
    .insert(evaluationResults)
    .values({
      ownerId: input.ownerId,
      projectId: input.projectId,
      outputId: input.outputId,
      blockId: input.blockId ?? null,
      snapshotId: input.snapshotId ?? null,
      rubricId: input.rubricId,
      criterionKey: input.criterionKey,
      source: input.source,
      resultText: input.resultText ?? '',
      verdict: input.verdict,
      evidenceRefs: input.evidenceRefs ?? [],
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('保存评价失败');
  return row;
}

export type EvaluationResultView = EvaluationResultRow & {
  level: string;
  rubricKey: string;
  criterionLabel: string;
};

function toView(row: EvaluationResultRow, rubric: EvaluationRubricRow | null): EvaluationResultView {
  const level = (rubric?.level ?? 'universal') as EvaluationLevel;
  const rubricKey = rubric?.rubricKey ?? '';
  return {
    ...row,
    level,
    rubricKey,
    criterionLabel: criterionLabel(level, rubricKey, row.criterionKey),
  };
}

/** 某输出的全部逐项评价；按准则与时间正序，前端只逐条显示，不求和。 */
export async function listEvaluationResults(
  ownerId: string,
  projectId: string,
  outputId: string,
): Promise<EvaluationResultView[]> {
  await requireProject(ownerId, projectId);
  await requireOutput(ownerId, projectId, outputId);
  const rows = await db
    .select({ result: evaluationResults, rubric: evaluationRubrics })
    .from(evaluationResults)
    .leftJoin(evaluationRubrics, eq(evaluationResults.rubricId, evaluationRubrics.id))
    .where(and(eq(evaluationResults.ownerId, ownerId), eq(evaluationResults.outputId, outputId)))
    .orderBy(evaluationResults.createdAt);
  return rows.map((row) => toView(row.result, row.rubric));
}

/** 某次快照上的评价：用于「同一快照多次生成」的对照，缺快照返回空数组。 */
export async function listEvaluationResultsBySnapshot(
  ownerId: string,
  snapshotId: string,
): Promise<EvaluationResultRow[]> {
  return db
    .select()
    .from(evaluationResults)
    .where(and(eq(evaluationResults.ownerId, ownerId), eq(evaluationResults.snapshotId, snapshotId)))
    .orderBy(evaluationResults.createdAt);
}

export type AddBlindReviewInput = {
  ownerId: string;
  projectId: string;
  pairedGroupId: string;
  outputId: string;
  reviewerAlias: string;
  source: 'author' | 'reader' | 'platform';
  scores: Record<string, number>;
  notes?: string | undefined;
};

/** 记录一份配对盲评：只存别名与作者录入的分数，不做自动评分。 */
export async function addBlindReview(input: AddBlindReviewInput): Promise<BlindReviewRow> {
  await requireProject(input.ownerId, input.projectId);
  await requireOutput(input.ownerId, input.projectId, input.outputId);
  const alias = input.reviewerAlias.trim();
  if (!alias) throw new Error('盲评必须记一个别名，便于回溯是谁评的');
  if (alias.length > 40) throw new Error('盲评别名过长（上限 40 字）');
  if (!['author', 'reader', 'platform'].includes(input.source)) throw new Error('未知的盲评来源');
  const entries = Object.entries(input.scores ?? {});
  if (entries.length === 0) throw new Error('盲评分数不能为空');
  for (const [key, value] of entries) {
    if (!key.trim()) throw new Error('盲评维度不能为空');
    if (typeof value !== 'number' || Number.isNaN(value)) throw new Error('盲评分数必须是数字');
  }
  const rows = await db
    .insert(blindReviews)
    .values({
      ownerId: input.ownerId,
      projectId: input.projectId,
      pairedGroupId: input.pairedGroupId,
      outputId: input.outputId,
      reviewerAlias: alias,
      source: input.source,
      scoresJson: input.scores,
      notes: input.notes ?? '',
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('保存盲评失败');
  return row;
}

/** 列出某项目的盲评；可按配对组过滤。 */
export async function listBlindReviews(
  ownerId: string,
  projectId: string,
  pairedGroupId?: string,
): Promise<BlindReviewRow[]> {
  await requireProject(ownerId, projectId);
  const conditions = [eq(blindReviews.ownerId, ownerId), eq(blindReviews.projectId, projectId)];
  if (pairedGroupId) conditions.push(eq(blindReviews.pairedGroupId, pairedGroupId));
  return db
    .select()
    .from(blindReviews)
    .where(and(...conditions))
    .orderBy(desc(blindReviews.createdAt));
}

export type BlindReviewGroup = {
  pairedGroupId: string;
  /** 该组下被盲评的不同输出数，不足 MIN_BLIND_PAIRS 只作参考 */
  pairCount: number;
  reviewCount: number;
  sufficient: boolean;
  note: string;
};

/** 按配对组汇总盲评样本量；结论永远带「样本不足，仅参考」的门槛。 */
export async function listBlindReviewGroups(
  ownerId: string,
  projectId: string,
): Promise<BlindReviewGroup[]> {
  const rows = await listBlindReviews(ownerId, projectId);
  const groups = new Map<string, { outputs: Set<string>; reviewCount: number }>();
  for (const row of rows) {
    const group = groups.get(row.pairedGroupId) ?? { outputs: new Set<string>(), reviewCount: 0 };
    group.outputs.add(row.outputId);
    group.reviewCount += 1;
    groups.set(row.pairedGroupId, group);
  }
  return [...groups.entries()].map(([pairedGroupId, group]) => ({
    pairedGroupId,
    pairCount: group.outputs.size,
    reviewCount: group.reviewCount,
    sufficient: isBlindSampleSufficient(group.outputs.size),
    note: blindReviewNote(group.outputs.size),
  }));
}

export type AddTypedExperimentInput = {
  ownerId: string;
  projectId: string;
  chapterId: string;
  ruleId: string;
  experimentType: string;
  condition: AblationCondition;
  snapshotId?: string | null | undefined;
  rubricVersion?: string | undefined;
  pairedGroupId?: string | null | undefined;
  hypothesis?: string | undefined;
  workId?: string | null | undefined;
};

/**
 * 新建多维消融实验：必须写 experiment_type、condition_json、rubric_version；
 * 给了 snapshot_id 就必须是本作者、本项目输出下的快照。跨形态标 channel 一律拒绝。
 */
export async function addTypedExperiment(input: AddTypedExperimentInput): Promise<AblationExperimentRow> {
  await requireProject(input.ownerId, input.projectId);
  const error = validateExperimentType(input.experimentType, input.condition);
  if (error) throw new Error(error);

  if (input.snapshotId) {
    const [snapshot] = await db
      .select({ id: resolvedProfileSnapshots.id, outputId: resolvedProfileSnapshots.outputId })
      .from(resolvedProfileSnapshots)
      .where(
        and(
          eq(resolvedProfileSnapshots.id, input.snapshotId),
          eq(resolvedProfileSnapshots.ownerId, input.ownerId),
        ),
      )
      .limit(1);
    if (!snapshot) throw new Error('找不到这次生成的快照');
    if (snapshot.outputId) {
      const [output] = await db
        .select({ id: writingOutputs.id, projectId: writingOutputs.projectId })
        .from(writingOutputs)
        .where(eq(writingOutputs.id, snapshot.outputId))
        .limit(1);
      if (!output || output.projectId !== input.projectId) throw new Error('找不到这次生成的快照');
    }
  }

  const rows = await db
    .insert(ablationExperiments)
    .values({
      ownerId: input.ownerId,
      projectId: input.projectId,
      chapterId: input.chapterId,
      ruleId: input.ruleId,
      workId: input.workId ?? null,
      hypothesis: input.hypothesis ?? '',
      status: 'planned',
      experimentType: input.experimentType,
      snapshotId: input.snapshotId ?? null,
      rubricVersion: input.rubricVersion ?? RUBRIC_VERSION,
      conditionJson: input.condition as unknown as Record<string, unknown>,
      pairedGroupId: input.pairedGroupId ?? null,
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('创建实验失败');
  return row;
}
