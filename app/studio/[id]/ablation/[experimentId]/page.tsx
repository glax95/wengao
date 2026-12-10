import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getProject } from '@/lib/repo/writing';
import {
  listEvaluations,
  listRulePreferences,
  listVersions,
  NOT_FOUND,
  requireExperiment,
} from '@/lib/repo/ablation';
import { AblationCompare } from '@/components/features/AblationCompare';
import type { ViewEvaluation, ViewVersion } from '@/components/features/ablation-view';
import { getConclusion, getProvenance } from '@/lib/repo/ablation-evidence';

const CONCLUSION_LABELS: Record<string, string> = {
  pending: '待验证',
  preliminary: '初步迹象',
  supported: '有证据支持',
  long_term: '长期稳定',
};

export const metadata: Metadata = { title: '规则消融对照' };

type Props = { params: Promise<{ id: string; experimentId: string }> };

export default async function AblationDetailPage({ params }: Props) {
  const { id, experimentId } = await params;
  const ownerId = await requireOwnerId();
  if (!(await getProject(ownerId, id))) notFound();
  try {
    const exp = await requireExperiment(ownerId, id, experimentId);
    const [versions, evals, prefs, provenance, conclusion] = await Promise.all([
      listVersions(ownerId, id, experimentId),
      listEvaluations(ownerId, id, experimentId),
      listRulePreferences(ownerId, id),
      getProvenance(ownerId, id, experimentId).catch(() => null),
      getConclusion(ownerId, id, exp.ruleId).catch(() => null),
    ]);
    const viewVersions: ViewVersion[] = versions.map((v) => ({
      id: v.id,
      variant: v.variant as ViewVersion['variant'],
      title: v.title,
      claim: v.claim,
      body: v.body,
      ruleChanges: v.ruleChanges,
      trace: v.trace,
      createdAt: v.createdAt.toISOString(),
    }));
    const viewEvals: ViewEvaluation[] = evals.map((e) => ({
      id: e.id,
      dimension: e.dimension as ViewEvaluation['dimension'],
      source: e.source as ViewEvaluation['source'],
      summary: e.summary,
      evidence: e.evidence,
      opinionFlag: e.opinionFlag,
      createdAt: e.createdAt.toISOString(),
    }));
    const pref = prefs.find((p) => p.ruleId === exp.ruleId);
    const provConditions = (provenance?.conditions ?? {}) as Record<string, unknown>;
    return (
      <>
      <section className="card" style={{ marginBottom: 18 }}>
        <div className="inst-section-head">
          <span className="inst-k">PROVENANCE / 本次生成条件</span>
          <p className="tiny muted">只记录模型、提示哈希与生成条件，不存完整 Prompt 与密钥。结论从待验证开始，多次实验才升级。</p>
        </div>
        <div style={{ display: 'grid', gap: 6, marginTop: 10 }}>
          <p className="small">
            <span className="mono">模型</span> {provenance?.model || '未记录'}
            {provenance?.provider ? `（${provenance.provider}）` : ''}
            {' · '}<span className="mono">生成状态</span> {provenance?.generationStatus ?? '未记录'}
          </p>
          <p className="tiny muted mono">
            Prompt 哈希：{provenance?.promptHash ? provenance.promptHash.slice(0, 16) + '…' : '无（未调用模型）'}
            {' · '}单变量：{exp.multiVariable ? '否（检测到其他规则也变化）' : '是'}
          </p>
          <p className="small muted">
            规则改前：{provenance?.ruleBefore ? JSON.stringify(provenance.ruleBefore) : '暂无记录'}
            {' → '}改后：{provenance?.ruleAfter ? JSON.stringify(provenance.ruleAfter) : '暂无记录'}
          </p>
          <p className="tiny muted">上下文条件：{Object.keys(provConditions).length > 0 ? JSON.stringify(provConditions).slice(0, 300) : '暂无记录'}</p>
          <p className="small">
            <span className="mono">结论</span> {CONCLUSION_LABELS[conclusion?.status ?? 'pending'] ?? '待验证'}
            {' · '}证据 {conclusion?.evidenceCount ?? 0} 条
            {conclusion?.summary ? ` · ${conclusion.summary}` : ''}
          </p>
        </div>
      </section>
      <AblationCompare
        projectId={id}
        experiment={{
          id: exp.id,
          ruleId: exp.ruleId,
          status: exp.status,
          hypothesis: exp.hypothesis,
          multiVariable: exp.multiVariable,
          decidedVariant: exp.decidedVariant,
          appliedVariant:
            exp.appliedVariant === 'A' || exp.appliedVariant === 'B' ? exp.appliedVariant : null,
        }}
        versions={viewVersions}
        evaluations={viewEvals}
        preference={pref?.preference ?? 'undecided'}
      />
      </>
    );
  } catch (error) {
    // 只有明确的「实验不存在/不归属」才转 404；数据库故障必须如实抛出，不能伪装成 404。
    if (error instanceof Error && error.message === NOT_FOUND) notFound();
    throw error;
  }
}
