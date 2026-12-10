import 'server-only';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  growthExperiments,
  styleProfiles,
  workMetrics,
  works,
  type GrowthExperimentRow,
  type StyleProfileRow,
  type WorkMetricRow,
  type WorkRow,
} from '@/lib/db/schema';
import { assertOwnsProject } from '@/lib/repo/writing';

/**
 * 写作 DNA 与作品增长仓储（P3）。所有写路径第一参数都是 ownerId，且先过归属校验。
 * 从 conversation.ts 拆出，避免巨文件堆叠；不改任何旧仓储语义。
 */

async function requireProject(ownerId: string, projectId: string): Promise<void> {
  const owns = await assertOwnsProject(ownerId, projectId);
  if (!owns) throw new Error('找不到这本稿子');
}

/* ---------------- 写作 DNA（按作者一份，upsert） ---------------- */

/** 写作 DNA 五维 + 证据，按 owner 一份；没有则建空档，不伪造画像。 */
export async function getStyleProfile(ownerId: string): Promise<StyleProfileRow> {
  const existing = await db
    .select()
    .from(styleProfiles)
    .where(eq(styleProfiles.ownerId, ownerId))
    .limit(1);
  if (existing[0]) return existing[0];
  const rows = await db
    .insert(styleProfiles)
    .values({ ownerId, dimensions: {}, evidence: {} })
    .onConflictDoNothing()
    .returning();
  if (rows[0]) return rows[0];
  const again = await db
    .select()
    .from(styleProfiles)
    .where(eq(styleProfiles.ownerId, ownerId))
    .limit(1);
  const row = again[0];
  if (!row) throw new Error('初始化写作 DNA 失败');
  return row;
}

/** 更新五维分数与证据（按需替换整份），仅本人。 */
export async function saveStyleProfile(
  ownerId: string,
  input: { dimensions: Record<string, number>; evidence: Record<string, string> },
): Promise<StyleProfileRow> {
  await getStyleProfile(ownerId);
  const rows = await db
    .update(styleProfiles)
    .set({ dimensions: input.dimensions, evidence: input.evidence, updatedAt: new Date() })
    .where(eq(styleProfiles.ownerId, ownerId))
    .returning();
  const row = rows[0];
  if (!row) throw new Error('保存写作 DNA 失败');
  return row;
}

/* ---------------- 作品档案 ---------------- */

export async function requireWork(ownerId: string, workId: string): Promise<WorkRow> {
  const rows = await db
    .select()
    .from(works)
    .where(and(eq(works.id, workId), eq(works.ownerId, ownerId)))
    .limit(1);
  const row = rows[0];
  if (!row) throw new Error('找不到这件作品');
  return row;
}

/** 列作品：传 projectId 时校验归属，不传则列本人全部。 */
export async function listWorks(ownerId: string, projectId?: string): Promise<WorkRow[]> {
  const conditions = [eq(works.ownerId, ownerId)];
  if (projectId) {
    await requireProject(ownerId, projectId);
    conditions.push(eq(works.projectId, projectId));
  }
  return db
    .select()
    .from(works)
    .where(and(...conditions))
    .orderBy(desc(works.createdAt));
}

/** 从项目建作品档案；summary 只放导出摘要，不放编造内容。 */
export async function createWork(input: {
  ownerId: string;
  projectId: string;
  title: string;
  summary?: string | undefined;
}): Promise<WorkRow> {
  await requireProject(input.ownerId, input.projectId);
  if (!input.title.trim()) throw new Error('作品标题不能为空');
  const rows = await db
    .insert(works)
    .values({
      projectId: input.projectId,
      ownerId: input.ownerId,
      title: input.title.trim(),
      summary: input.summary ?? '',
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('建立作品档案失败');
  return row;
}

/** 写 AI 复盘文本（调用方保证模型返回；无模型不调用本函数）。 */
export async function saveRetrospective(
  ownerId: string,
  workId: string,
  retrospective: string,
): Promise<WorkRow> {
  await requireWork(ownerId, workId);
  const rows = await db
    .update(works)
    .set({ retrospective })
    .where(and(eq(works.id, workId), eq(works.ownerId, ownerId)))
    .returning();
  const row = rows[0];
  if (!row) throw new Error('保存复盘失败');
  return row;
}

/** 取一件作品（带归属校验）。 */
export async function getWork(ownerId: string, workId: string): Promise<WorkRow> {
  return requireWork(ownerId, workId);
}

/* ---------------- 作品指标（只认 manual/file） ---------------- */

export const METRIC_SOURCES = ['manual', 'file'] as const;
export type MetricSource = (typeof METRIC_SOURCES)[number];

/** 补录一条指标；source 必须是 manual|file，禁止 ai 或未标注来源。 */
export async function addWorkMetric(input: {
  ownerId: string;
  workId: string;
  platform: string;
  metric: string;
  value: string;
  source: string;
}): Promise<WorkMetricRow> {
  await requireWork(input.ownerId, input.workId);
  if (!METRIC_SOURCES.includes(input.source as MetricSource)) {
    throw new Error('指标来源只能是手动补录或文件导入');
  }
  if (!input.platform.trim() || !input.metric.trim() || !input.value.trim()) {
    throw new Error('平台、指标名与数值都不能为空');
  }
  const rows = await db
    .insert(workMetrics)
    .values({
      workId: input.workId,
      ownerId: input.ownerId,
      platform: input.platform.trim(),
      metric: input.metric.trim(),
      value: input.value.trim(),
      source: input.source,
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('补录指标失败');
  return row;
}

/** 列作品指标；通过作品归属校验，绝不返回他人数据。 */
export async function listWorkMetrics(ownerId: string, workId: string): Promise<WorkMetricRow[]> {
  await requireWork(ownerId, workId);
  return db
    .select()
    .from(workMetrics)
    .where(and(eq(workMetrics.workId, workId), eq(workMetrics.ownerId, ownerId)))
    .orderBy(desc(workMetrics.capturedAt));
}

/* ---------------- 增长实验（单变量） ---------------- */

export const EXPERIMENT_STATUSES = ['planned', 'running', 'done'] as const;
export type ExperimentStatus = (typeof EXPERIMENT_STATUSES)[number];

/** 新建单变量实验；variable 必须恰好一个变量，逗号/分号分隔的多变量拒绝。 */
export async function addGrowthExperiment(input: {
  ownerId: string;
  workId: string;
  hypothesis: string;
  variable: string;
}): Promise<GrowthExperimentRow> {
  await requireWork(input.ownerId, input.workId);
  const variable = input.variable.trim();
  if (!input.hypothesis.trim() || !variable) throw new Error('假设与变量都不能为空');
  // 中文连接词不带空格，不能依赖 \s 边界；「标题和开头」「标题与开头」「标题及开头」都要拦。
  if (/[,，;、；]/.test(variable) || /(?:和|与|及|\band\b)/i.test(variable)) {
    throw new Error('一次实验只测一个变量，请拆分后再建');
  }
  const rows = await db
    .insert(growthExperiments)
    .values({ workId: input.workId, ownerId: input.ownerId, hypothesis: input.hypothesis.trim(), variable })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('建立实验失败');
  return row;
}

/** 列实验；通过作品归属校验。 */
export async function listGrowthExperiments(
  ownerId: string,
  workId: string,
): Promise<GrowthExperimentRow[]> {
  await requireWork(ownerId, workId);
  return db
    .select()
    .from(growthExperiments)
    .where(and(eq(growthExperiments.workId, workId), eq(growthExperiments.ownerId, ownerId)))
    .orderBy(desc(growthExperiments.createdAt));
}

/**
 * 更新实验状态/结果；结果由作者或 AI 复盘填，标来源由调用方负责措辞。
 * DEBT-009：workId 必填并压进 SQL 归属条件，A 路径不能改 B 作品的实验（深审 Should Fix）。
 */
export async function updateGrowthExperiment(
  ownerId: string,
  experimentId: string,
  input: { status: string; result?: string | undefined; workId: string },
): Promise<GrowthExperimentRow> {
  if (!EXPERIMENT_STATUSES.includes(input.status as ExperimentStatus)) {
    throw new Error('未知实验状态');
  }
  if (!input.workId) throw new Error('缺少作品归属');
  const conditions = [
    eq(growthExperiments.id, experimentId),
    eq(growthExperiments.ownerId, ownerId),
    eq(growthExperiments.workId, input.workId),
  ];
  const rows = await db
    .update(growthExperiments)
    .set({
      status: input.status,
      result: input.result ?? '',
    })
    .where(and(...conditions))
    .returning();
  const row = rows[0];
  if (!row) throw new Error('更新实验失败或无权操作');
  return row;
}
