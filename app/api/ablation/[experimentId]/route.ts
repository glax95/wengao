import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { getChapter } from '@/lib/repo/writing';
import { listEnabledRules } from '@/lib/repo/rules';
import { listWorks, listWorkMetrics } from '@/lib/repo/growth';
import { resolveOwnerConfig } from '@/lib/repo/llm-settings';
import { resolveConfig } from '@/lib/llm/client';
import {
  NOT_FOUND,
  addEvaluation,
  applyAblationToChapter,
  listEvaluations,
  listExperiments,
  listRulePreferences,
  listVersions,
  requireExperiment,
  restoreAblationToChapter,
  setExperimentStatus,
  setRulePreference,
  type ExperimentStatus,
} from '@/lib/repo/ablation';
import { analyzeDifference, evaluateDeterministic } from '@/lib/agent/ablation';
import { getConclusion, getProvenance, refreshConclusionFromEvidence } from '@/lib/repo/ablation-evidence';

/**
 * 单次消融实验（P5）：GET 取全部对照/评价；POST 按 action 记偏好、生成评价、应用回写、回滚、导出。
 * 所有按 experimentId 的操作先经 requireExperiment 做三元组归属，查不到统一 404。
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ experimentId: string }> };

const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('preference'), projectId: z.string().uuid(), variant: z.enum(['A', 'B', 'undecided']) }),
  z.object({ action: z.literal('evaluate'), projectId: z.string().uuid() }),
  z.object({ action: z.literal('apply'), projectId: z.string().uuid(), expectedBody: z.string(), expectedClaim: z.string(), variant: z.enum(['A', 'B']) }),
  z.object({ action: z.literal('restore'), projectId: z.string().uuid(), expectedBody: z.string(), expectedClaim: z.string() }),
  z.object({ action: z.literal('complete'), projectId: z.string().uuid(), variant: z.enum(['A', 'B']) }),
]);

/** 统一错误映射：归属/不存在 → 404，其余 400，不泄漏存在性、不 500。 */
function fail(err: unknown): NextResponse {
  const message = err instanceof Error ? err.message : '操作失败';
  const notFound = message === NOT_FOUND || message === '找不到这本稿子';
  return NextResponse.json({ error: message }, { status: notFound ? 404 : 400 });
}

/** P6-3：按本规则真实实验/偏好证据推进结论状态，不写回 decidedVariant 或偏好表。 */
async function syncConclusion(
  ownerId: string,
  projectId: string,
  ruleId: string,
): Promise<void> {
  try {
    const [experiments, preferences] = await Promise.all([
      listExperiments(ownerId, projectId, ruleId),
      listRulePreferences(ownerId, projectId),
    ]);
    const done = experiments.filter((e) => e.status === 'done');
    const nonMultiDone = done.filter((e) => !e.multiVariable).length;
    const explicit = preferences.filter(
      (p) => p.ruleId === ruleId && (p.preference === 'keep' || p.preference === 'drop'),
    ).length;
    await refreshConclusionFromEvidence({
      ownerId,
      projectId,
      ruleId,
      doneExperiments: done.length,
      nonMultiVariableDone: nonMultiDone,
      explicitPreferences: explicit,
    });
  } catch (err) {
    // 结论状态是辅助证据视图，失败不影响 P5 实验主流程，但必须留痕。
    console.error('[ablation] 推进结论状态失败', { ownerId, projectId, ruleId, err });
  }
}

export async function GET(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { experimentId } = await params;
  const url = new URL(request.url);
  const projectId = url.searchParams.get('projectId');
  if (!projectId) return NextResponse.json({ error: '缺少 projectId' }, { status: 400 });
  try {
    const exp = await requireExperiment(ownerId, projectId, experimentId);
    const [versions, evaluations, preferences, history, provenance, conclusion] = await Promise.all([
      listVersions(ownerId, projectId, experimentId),
      listEvaluations(ownerId, projectId, experimentId),
      listRulePreferences(ownerId, projectId),
      listExperiments(ownerId, projectId, exp.ruleId),
      getProvenance(ownerId, projectId, experimentId),
      getConclusion(ownerId, projectId, exp.ruleId),
    ]);
    return NextResponse.json({
      experiment: exp,
      versions,
      evaluations,
      provenance,
      conclusion,
      rulePreference: preferences.find((p) => p.ruleId === exp.ruleId) ?? null,
      history: history.map((e) => ({
        id: e.id,
        status: e.status,
        multiVariable: e.multiVariable,
        decidedVariant: e.decidedVariant,
        createdAt: e.createdAt,
      })),
    });
  } catch (err) {
    return fail(err);
  }
}

export async function POST(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { experimentId } = await params;
  const raw: unknown = await request.json().catch(() => null);
  const parsed = actionSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? '请求格式不对' },
      { status: 400 },
    );
  }
  const body = parsed.data;
  try {
    const exp = await requireExperiment(ownerId, body.projectId, experimentId);

    if (body.action === 'preference') {
      // 多变量不可归因：不写偏好，也不写本次选择。
      if (exp.multiVariable) {
        return NextResponse.json({ error: '多变量实验不可归因，不记录偏好' }, { status: 400 });
      }
      const decidedVariant = body.variant === 'undecided' ? '' : body.variant;
      const updated = await setExperimentStatus(ownerId, body.projectId, experimentId, {
        status: exp.status as ExperimentStatus,
        decidedVariant,
        expectedVersion: exp.version,
      });
      const pref = await setRulePreference({
        ownerId,
        projectId: body.projectId,
        ruleId: exp.ruleId,
        experimentId,
        preference: body.variant === 'undecided' ? 'undecided' : body.variant === 'A' ? 'keep' : 'drop',
      });
      await addEvaluation({
        ownerId,
        projectId: body.projectId,
        experimentId,
        dimension: 'author',
        source: 'author',
        summary:
          body.variant === 'undecided'
            ? '作者暂未决定偏好。'
            : `作者本次偏好 ${body.variant} 版。`,
        evidence: [experimentId],
        opinionFlag: false,
      });
      await syncConclusion(ownerId, body.projectId, exp.ruleId);
      return NextResponse.json({ preference: pref, experiment: updated });
    }

    if (body.action === 'complete') {
      // 决策只由 preference 写入；complete 仅标记实验完成，不替作者回写偏好。
      const updated = await setExperimentStatus(ownerId, body.projectId, experimentId, {
        status: 'done',
        expectedVersion: exp.version,
      });
      await syncConclusion(ownerId, body.projectId, exp.ruleId);
      return NextResponse.json({ experiment: updated });
    }

    if (body.action === 'evaluate') {
      const versions = await listVersions(ownerId, body.projectId, experimentId);
      const a = versions.find((v) => v.variant === 'A');
      const b = versions.find((v) => v.variant === 'B');
      if (!a || !b) return NextResponse.json({ error: '还没有完整的 A/B 两版' }, { status: 400 });
      const rules = await listEnabledRules(ownerId, body.projectId);
      const deterministic = evaluateDeterministic({
        chapter: { idx: 1, title: a.title, claim: a.claim, body: a.body },
        variantBody: b.body,
        rules,
      });
      await addEvaluation({
        ownerId,
        projectId: body.projectId,
        experimentId,
        dimension: deterministic.writing.dimension,
        source: deterministic.writing.source,
        summary: deterministic.writing.summary,
        evidence: deterministic.writing.evidence,
        opinionFlag: deterministic.writing.opinionFlag,
      });
      await addEvaluation({
        ownerId,
        projectId: body.projectId,
        experimentId,
        dimension: deterministic.reading.dimension,
        source: deterministic.reading.source,
        summary: deterministic.reading.summary,
        evidence: deterministic.reading.evidence,
        opinionFlag: deterministic.reading.opinionFlag,
      });
      // 传播维度：只读真实补录数据，无数据如实说暂无，不推断因果。
      const works = await listWorks(ownerId, body.projectId);
      const metrics = (
        await Promise.all(works.map((w) => listWorkMetrics(ownerId, w.id)))
      ).flat();
      const reachSummary = metrics.length === 0
        ? '暂无已补录的传播数据，无法评价这一维度。'
        : `已补录 ${metrics.length} 条传播指标，仅作参考，不推断规则与传播效果的因果关系。`;
      await addEvaluation({
        ownerId,
        projectId: body.projectId,
        experimentId,
        dimension: 'reach',
        source: 'platform',
        summary: reachSummary,
        evidence: metrics.map((m) => `${m.platform} ${m.metric}: ${m.value}`),
        opinionFlag: false,
      });
      // 作者偏好维度：用户实际选择才写；未表态如实说暂无，不替作者猜。
      const existing = await listEvaluations(ownerId, body.projectId, experimentId);
      if (!existing.some((e) => e.dimension === 'author')) {
        const prefs = await listRulePreferences(ownerId, body.projectId);
        const mine = prefs.find((p) => p.ruleId === exp.ruleId && p.experimentId === experimentId);
        await addEvaluation({
          ownerId,
          projectId: body.projectId,
          experimentId,
          dimension: 'author',
          source: 'author',
          summary: mine
            ? mine.preference === 'keep'
              ? '作者本次偏好 A 版。'
              : mine.preference === 'drop'
                ? '作者本次偏好 B 版。'
                : '作者本次暂未决定偏好。'
            : '作者尚未表态，暂无偏好结论。',
          evidence: mine ? [experimentId] : [],
          opinionFlag: false,
        });
      }
      // AI 定性意见：标 model-opinion；未配置/额度不足/失败一律不生成，不冒充。
      const config = await resolveOwnerConfig(ownerId).catch(() => resolveConfig());
      const opinion = await analyzeDifference({
        ownerId,
        config,
        design: {
          ruleId: exp.ruleId,
          ruleName: rules.find((r) => (r.uuid ?? r.id) === exp.ruleId)?.name ?? exp.ruleId,
          hypothesis: exp.hypothesis,
          evidenceHints: [],
        },
        original: a.body,
        variant: b.body,
        knownMetrics: metrics,
      });
      if (opinion) {
        await addEvaluation({
          ownerId,
          projectId: body.projectId,
          experimentId,
          dimension: opinion.dimension,
          source: opinion.source,
          summary: opinion.summary,
          evidence: opinion.evidence,
          opinionFlag: opinion.opinionFlag,
        });
      }
      const all = await listEvaluations(ownerId, body.projectId, experimentId);
      return NextResponse.json({ evaluations: all, aiAnalyzed: opinion !== null });
    }

    if (body.action === 'apply') {
      const versions = await listVersions(ownerId, body.projectId, experimentId);
      const target = versions.find((v) => v.variant === body.variant);
      if (!target) return NextResponse.json({ error: '找不到该版本的快照' }, { status: 400 });
      const found = await getChapter(ownerId, exp.chapterId);
      if (!found || found.project.id !== body.projectId) {
        return NextResponse.json({ error: '找不到这一章' }, { status: 404 });
      }
      const snapshot = await applyAblationToChapter({
        ownerId,
        projectId: body.projectId,
        experimentId,
        chapterId: exp.chapterId,
        expectedBody: body.expectedBody,
        expectedClaim: body.expectedClaim,
        title: target.title,
        body: target.body,
        claim: target.claim,
        trace: target.trace,
        appliedVariant: body.variant,
      });
      return NextResponse.json({ applied: true, rollbackSnapshotId: snapshot.id });
    }

    if (body.action === 'restore') {
      await restoreAblationToChapter({
        ownerId,
        projectId: body.projectId,
        experimentId,
        expectedBody: body.expectedBody,
        expectedClaim: body.expectedClaim,
      });
      return NextResponse.json({ restored: true });
    }

    return NextResponse.json({ error: '未知操作' }, { status: 400 });
  } catch (err) {
    return fail(err);
  }
}
