import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getProject } from '@/lib/repo/writing';
import {
  listEvaluations,
  listRulePreferences,
  listVersions,
  requireExperiment,
} from '@/lib/repo/ablation';
import { AblationCompare } from '@/components/features/AblationCompare';
import type { ViewEvaluation, ViewVersion } from '@/components/features/ablation-view';

export const metadata: Metadata = { title: '规则消融对照' };

type Props = { params: Promise<{ id: string; experimentId: string }> };

export default async function AblationDetailPage({ params }: Props) {
  const { id, experimentId } = await params;
  const ownerId = await requireOwnerId();
  if (!(await getProject(ownerId, id))) notFound();
  try {
    const exp = await requireExperiment(ownerId, id, experimentId);
    const [versions, evals, prefs] = await Promise.all([
      listVersions(ownerId, id, experimentId),
      listEvaluations(ownerId, id, experimentId),
      listRulePreferences(ownerId, id),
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
    return (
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
    );
  } catch {
    notFound();
  }
}
