import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import {
  NOT_FOUND,
  listEvaluations,
  listVersions,
  requireExperiment,
} from '@/lib/repo/ablation';

/** 实验数据导出（P5）：单独 JSON，含原稿快照、规则变化、四维评价与用户选择；不覆盖正文导出。 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ experimentId: string }> };

export async function GET(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { experimentId } = await params;
  const projectId = new URL(request.url).searchParams.get('projectId');
  if (!projectId) return NextResponse.json({ error: '缺少 projectId' }, { status: 400 });
  try {
    const exp = await requireExperiment(ownerId, projectId, experimentId);
    const [versions, evaluations] = await Promise.all([
      listVersions(ownerId, projectId, experimentId),
      listEvaluations(ownerId, projectId, experimentId),
    ]);
    const payload = {
      exportedAt: new Date().toISOString(),
      experiment: {
        id: exp.id,
        ruleId: exp.ruleId,
        status: exp.status,
        hypothesis: exp.hypothesis,
        multiVariable: exp.multiVariable,
        decidedVariant: exp.decidedVariant,
      },
      versions: versions.map((v) => ({
        variant: v.variant,
        title: v.title,
        claim: v.claim,
        body: v.body,
        ruleChanges: v.ruleChanges,
        trace: v.trace,
      })),
      evaluations: evaluations.map((e) => ({
        dimension: e.dimension,
        source: e.source,
        summary: e.summary,
        evidence: e.evidence,
        opinionFlag: e.opinionFlag,
      })),
      // 用户选择：按本次实验的 decidedVariant 回溯，不取规则的当前偏好。
      // rule_preferences 只保留「当前态」，同一规则后续实验会覆盖它，不能代表历史实验。
      userPreference:
        exp.decidedVariant === 'A' || exp.decidedVariant === 'B'
          ? {
              preference: exp.decidedVariant === 'A' ? 'keep' : 'drop',
              experimentId,
              updatedAt: exp.updatedAt.toISOString(),
            }
          : null,
      note: 'AI 评价只是模型意见，不构成客观实验结论；四维独立呈现，无总分。',
    };
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    return new NextResponse(JSON.stringify(payload, null, 2), {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="ablation-${day}.json"`,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : '导出失败';
    return NextResponse.json(
      { error: message },
      { status: message === NOT_FOUND ? 404 : 400 },
    );
  }
}
