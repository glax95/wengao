import 'server-only';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  ablationEvaluations,
  ablationExperiments,
  ablationVersions,
  chapters,
  ruleMeta,
  rulePreferences,
  rules,
  type AblationEvaluationRow,
  type AblationExperimentRow,
  type AblationVersionRow,
  type RuleMetaRow,
  type RulePreferenceRow,
} from '@/lib/db/schema';
import { assertOwnsProject } from '@/lib/repo/writing';

/**
 * P5 消融实验仓储：实验/版本/评价/偏好/规则补充五表。
 * 所有查询一律 ownerId + projectId 双归属；experimentId 查不到统一抛「找不到该实验」（路由转 404），
 * 不泄漏存在性、不 500。原章正文只通过 apply/restore 的 CAS 路径改动。
 */

export const EXPERIMENT_STATUSES = ['planned', 'running', 'done', 'cancelled'] as const;
export type ExperimentStatus = (typeof EXPERIMENT_STATUSES)[number];
export const EVALUATION_DIMENSIONS = ['writing', 'reading', 'author', 'reach'] as const;
export type EvaluationDimension = (typeof EVALUATION_DIMENSIONS)[number];
export const EVALUATION_SOURCES = ['ai', 'author', 'platform', 'system'] as const;
export type EvaluationSource = (typeof EVALUATION_SOURCES)[number];
export const PREFERENCES = ['keep', 'drop', 'undecided'] as const;
export type Preference = (typeof PREFERENCES)[number];

/** 归属不成立一律同一句话，避免泄漏资源是否存在。 */
export const NOT_FOUND = '找不到该实验';

async function requireProject(ownerId: string, projectId: string): Promise<void> {
  const owns = await assertOwnsProject(ownerId, projectId);
  if (!owns) throw new Error(NOT_FOUND);
}

/**
 * 按 (id, projectId, ownerId) 取一条实验；任何一项不匹配都视为不存在。
 * 这是所有按 experimentId 操作的统一入口，杜绝跨作者/跨书访问。
 */
export async function requireExperiment(
  ownerId: string,
  projectId: string,
  experimentId: string,
): Promise<AblationExperimentRow> {
  await requireProject(ownerId, projectId);
  const rows = await db
    .select()
    .from(ablationExperiments)
    .where(
      and(
        eq(ablationExperiments.id, experimentId),
        eq(ablationExperiments.projectId, projectId),
        eq(ablationExperiments.ownerId, ownerId),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error(NOT_FOUND);
  return row;
}

/** 列出某本书的实验历史，按创建时间倒序；无数据显示空数组，不报错。 */
export async function listExperiments(
  ownerId: string,
  projectId: string,
  ruleId?: string | undefined,
): Promise<AblationExperimentRow[]> {
  await requireProject(ownerId, projectId);
  const conditions = [
    eq(ablationExperiments.projectId, projectId),
    eq(ablationExperiments.ownerId, ownerId),
  ];
  if (ruleId) conditions.push(eq(ablationExperiments.ruleId, ruleId));
  return db
    .select()
    .from(ablationExperiments)
    .where(and(...conditions))
    .orderBy(desc(ablationExperiments.createdAt));
}

/** 新建实验。章节归属由调用方先校验（getChapter）；这里只校验项目归属。 */
export async function addExperiment(input: {
  ownerId: string;
  projectId: string;
  chapterId: string;
  ruleId: string;
  /** P6.1：可选关联作品；归属由调用路由用 getWork 校验后才传入 */
  workId?: string | undefined;
  hypothesis?: string | undefined;
  multiVariable?: boolean | undefined;
}): Promise<AblationExperimentRow> {
  await requireProject(input.ownerId, input.projectId);
  const rows = await db
    .insert(ablationExperiments)
    .values({
      ownerId: input.ownerId,
      projectId: input.projectId,
      chapterId: input.chapterId,
      ruleId: input.ruleId,
      workId: input.workId ?? null,
      hypothesis: input.hypothesis ?? '',
      multiVariable: input.multiVariable ?? false,
      status: 'planned',
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('创建实验失败');
  return row;
}

/** 更新实验状态/版本（CAS：version 必须等于 expected），返回新行；版本不符抛冲突。 */
export async function setExperimentStatus(
  ownerId: string,
  projectId: string,
  experimentId: string,
  input: {
    status: ExperimentStatus;
    decidedVariant?: string | undefined;
    expectedVersion: number;
    multiVariable?: boolean | undefined;
  },
): Promise<AblationExperimentRow> {
  if (!EXPERIMENT_STATUSES.includes(input.status)) throw new Error('未知实验状态');
  const current = await requireExperiment(ownerId, projectId, experimentId);
  const updated: Record<string, unknown> = {
    status: input.status,
    version: current.version + 1,
    updatedAt: new Date(),
  };
  if (input.decidedVariant !== undefined) updated.decidedVariant = input.decidedVariant;
  if (input.multiVariable !== undefined) updated.multiVariable = input.multiVariable;
  const rows = await db
    .update(ablationExperiments)
    .set(updated)
    .where(
      and(
        eq(ablationExperiments.id, experimentId),
        eq(ablationExperiments.projectId, projectId),
        eq(ablationExperiments.ownerId, ownerId),
        eq(ablationExperiments.version, input.expectedVersion),
      ),
    )
    .returning();
  const row = rows[0];
  if (!row) throw new Error('实验已被其他人更新，请刷新后重试');
  return row;
}

/** 写入一个对照版本快照；variant 只允许 A / B / A-applied-before。 */
export async function addVersion(input: {
  ownerId: string;
  projectId: string;
  experimentId: string;
  variant: 'A' | 'B' | 'A-applied-before';
  title: string;
  claim: string;
  body: string;
  ruleChanges?: string[] | undefined;
  trace?: string[] | undefined;
}): Promise<AblationVersionRow> {
  await requireExperiment(input.ownerId, input.projectId, input.experimentId);
  const rows = await db
    .insert(ablationVersions)
    .values({
      ownerId: input.ownerId,
      projectId: input.projectId,
      experimentId: input.experimentId,
      variant: input.variant,
      title: input.title,
      claim: input.claim,
      body: input.body,
      ruleChanges: input.ruleChanges ?? [],
      trace: input.trace ?? [],
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('保存对照版本失败');
  return row;
}

/** 取一次实验的两个版本（A/B），按创建顺序；缺失版本如实返回空。 */
export async function listVersions(
  ownerId: string,
  projectId: string,
  experimentId: string,
): Promise<AblationVersionRow[]> {
  await requireExperiment(ownerId, projectId, experimentId);
  return db
    .select()
    .from(ablationVersions)
    .where(
      and(
        eq(ablationVersions.experimentId, experimentId),
        eq(ablationVersions.projectId, projectId),
        eq(ablationVersions.ownerId, ownerId),
      ),
    )
    .orderBy(ablationVersions.createdAt);
}

/**
 * 事务内：把当前原章写入回滚快照，再带 expectedBody/expectedClaim 条件更新原章。
 * 任一条件不符整体回滚，绝不静默成功；这是「应用到正文」的唯一路径。
 */
export async function applyAblationToChapter(input: {
  ownerId: string;
  projectId: string;
  experimentId: string;
  chapterId: string;
  expectedBody: string;
  expectedClaim: string;
  title: string;
  body: string;
  claim: string;
  trace?: string[] | undefined;
  appliedVariant: 'A' | 'B';
}): Promise<AblationVersionRow> {
  const exp = await requireExperiment(input.ownerId, input.projectId, input.experimentId);
  if (exp.chapterId !== input.chapterId) throw new Error('实验与章节不匹配');
  const owns = await assertOwnsProject(input.ownerId, input.projectId);
  if (!owns) throw new Error(NOT_FOUND);

  return db.transaction(async (tx) => {
    const currentRows = await tx
      .select()
      .from(chapters)
      .where(
        and(
          eq(chapters.id, input.chapterId),
          eq(chapters.projectId, input.projectId),
        ),
      )
      .limit(1);
    const current = currentRows[0];
    if (!current || current.body !== input.expectedBody || current.claim !== input.expectedClaim) {
      throw new Error('原文已变化，请刷新后重试');
    }
    const snapshotRows = await tx
      .insert(ablationVersions)
      .values({
        ownerId: input.ownerId,
        projectId: input.projectId,
        experimentId: input.experimentId,
        variant: 'A-applied-before',
        title: current.title,
        claim: current.claim,
        body: current.body,
        ruleChanges: [],
        trace: input.trace ?? [],
      })
      .returning();
    const snapshot = snapshotRows[0];
    if (!snapshot) throw new Error('保存回滚快照失败');
    const updated = await tx
      .update(chapters)
      .set({ title: input.title, claim: input.claim, body: input.body, updatedAt: new Date() })
      .where(
        and(
          eq(chapters.id, input.chapterId),
          eq(chapters.projectId, input.projectId),
          eq(chapters.body, input.expectedBody),
          eq(chapters.claim, input.expectedClaim),
        ),
      )
      .returning();
    if (!updated[0]) throw new Error('原文已变化，本次未写入');
    const stateRows = await tx
      .update(ablationExperiments)
      .set({
        appliedVariant: input.appliedVariant,
        version: exp.version + 1,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(ablationExperiments.id, input.experimentId),
          eq(ablationExperiments.projectId, input.projectId),
          eq(ablationExperiments.ownerId, input.ownerId),
          eq(ablationExperiments.version, exp.version),
        ),
      )
      .returning();
    if (!stateRows[0]) throw new Error('实验状态已变化，本次未写入');
    return snapshot;
  });
}

/** 回滚：从 A-applied-before 快照按同一 CAS 条件写回原章。 */
export async function restoreAblationToChapter(input: {
  ownerId: string;
  projectId: string;
  experimentId: string;
  /** 当前正文：作为 CAS 条件，并发 apply 改动后回滚必须失败而不是覆盖 */
  expectedBody: string;
  expectedClaim: string;
}): Promise<void> {
  const exp = await requireExperiment(input.ownerId, input.projectId, input.experimentId);
  await db.transaction(async (tx) => {
    const snaps = await tx
      .select()
      .from(ablationVersions)
      .where(
        and(
          eq(ablationVersions.experimentId, input.experimentId),
          eq(ablationVersions.projectId, input.projectId),
          eq(ablationVersions.ownerId, input.ownerId),
          eq(ablationVersions.variant, 'A-applied-before'),
        ),
      )
      .orderBy(desc(ablationVersions.createdAt))
      .limit(1);
    const snap = snaps[0];
    if (!snap) throw new Error('没有可回滚的原文快照');
    const rows = await tx
      .update(chapters)
      .set({ title: snap.title, claim: snap.claim, body: snap.body, updatedAt: new Date() })
      .where(
        and(
          eq(chapters.id, exp.chapterId),
          eq(chapters.projectId, input.projectId),
          eq(chapters.body, input.expectedBody),
          eq(chapters.claim, input.expectedClaim),
        ),
      )
      .returning();
    if (!rows[0]) throw new Error('原文已变化，本次未回滚');
    const stateRows = await tx
      .update(ablationExperiments)
      .set({ appliedVariant: '', version: exp.version + 1, updatedAt: new Date() })
      .where(
        and(
          eq(ablationExperiments.id, input.experimentId),
          eq(ablationExperiments.projectId, input.projectId),
          eq(ablationExperiments.ownerId, input.ownerId),
          eq(ablationExperiments.version, exp.version),
        ),
      )
      .returning();
    if (!stateRows[0]) throw new Error('实验状态已变化，本次未回滚');
  });
}

/** 写入一条评价；AI 定性结论必须 opinionFlag=true 且 evidence 非空，否则拒绝。 */
export async function addEvaluation(input: {
  ownerId: string;
  projectId: string;
  experimentId: string;
  dimension: EvaluationDimension;
  source: EvaluationSource;
  summary: string;
  evidence?: string[] | undefined;
  opinionFlag?: boolean | undefined;
}): Promise<AblationEvaluationRow> {
  if (!EVALUATION_DIMENSIONS.includes(input.dimension)) throw new Error('未知评价维度');
  if (!EVALUATION_SOURCES.includes(input.source)) throw new Error('未知评价来源');
  const evidence = input.evidence ?? [];
  const opinionFlag = input.opinionFlag ?? false;
  if (opinionFlag && evidence.length === 0) throw new Error('AI 定性结论必须给出证据');
  await requireExperiment(input.ownerId, input.projectId, input.experimentId);
  const rows = await db
    .insert(ablationEvaluations)
    .values({
      ownerId: input.ownerId,
      projectId: input.projectId,
      experimentId: input.experimentId,
      dimension: input.dimension,
      source: input.source,
      summary: input.summary,
      evidence,
      opinionFlag,
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('保存评价失败');
  return row;
}

/** 列出一次实验的四维评价，按维度与来源分别返回，不合并。 */
export async function listEvaluations(
  ownerId: string,
  projectId: string,
  experimentId: string,
): Promise<AblationEvaluationRow[]> {
  await requireExperiment(ownerId, projectId, experimentId);
  return db
    .select()
    .from(ablationEvaluations)
    .where(
      and(
        eq(ablationEvaluations.experimentId, experimentId),
        eq(ablationEvaluations.projectId, projectId),
        eq(ablationEvaluations.ownerId, ownerId),
      ),
    )
    .orderBy(ablationEvaluations.dimension);
}

/** 记录用户对某规则在该书的当前偏好（覆盖只影响当前态，历史实验不删）。 */
export async function setRulePreference(input: {
  ownerId: string;
  projectId: string;
  ruleId: string;
  experimentId: string;
  preference: Preference;
}): Promise<RulePreferenceRow> {
  if (!PREFERENCES.includes(input.preference)) throw new Error('未知偏好');
  await requireProject(input.ownerId, input.projectId);
  const rows = await db
    .insert(rulePreferences)
    .values({
      ownerId: input.ownerId,
      projectId: input.projectId,
      ruleId: input.ruleId,
      experimentId: input.experimentId,
      preference: input.preference,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [rulePreferences.projectId, rulePreferences.ruleId, rulePreferences.ownerId],
      set: {
        preference: input.preference,
        experimentId: input.experimentId,
        updatedAt: new Date(),
      },
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('保存偏好失败');
  return row;
}

/** 列出该书全部规则的当前偏好；无偏好显示空，不伪造。 */
export async function listRulePreferences(
  ownerId: string,
  projectId: string,
): Promise<RulePreferenceRow[]> {
  await requireProject(ownerId, projectId);
  return db
    .select()
    .from(rulePreferences)
    .where(and(eq(rulePreferences.projectId, projectId), eq(rulePreferences.ownerId, ownerId)));
}

/** 规则补充信息：按需写入；同一作者同一规则一条，重复写覆盖。 */
export async function saveRuleMeta(input: {
  ownerId: string;
  ruleId: string;
  articleType: string;
  scene: string;
  expected: string;
  sideEffect: string;
  priority: number;
}): Promise<RuleMetaRow> {
  // 规则归属先于写入：不能拿别人的 ruleId 挂自己的补充信息。
  const owned = await db
    .select({ id: rules.id })
    .from(rules)
    .where(and(eq(rules.id, input.ruleId), eq(rules.ownerId, input.ownerId)))
    .limit(1);
  if (!owned[0]) throw new Error('找不到这条规则');
  const rows = await db
    .insert(ruleMeta)
    .values({
      ownerId: input.ownerId,
      ruleId: input.ruleId,
      articleType: input.articleType,
      scene: input.scene,
      expected: input.expected,
      sideEffect: input.sideEffect,
      priority: input.priority,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [ruleMeta.ruleId, ruleMeta.ownerId],
      set: {
        articleType: input.articleType,
        scene: input.scene,
        expected: input.expected,
        sideEffect: input.sideEffect,
        priority: input.priority,
        updatedAt: new Date(),
      },
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('保存规则补充信息失败');
  return row;
}

/** 列出该作者全部规则补充信息（按规则页一次性取回）。 */
export async function listRuleMeta(ownerId: string): Promise<RuleMetaRow[]> {
  return db.select().from(ruleMeta).where(eq(ruleMeta.ownerId, ownerId));
}
