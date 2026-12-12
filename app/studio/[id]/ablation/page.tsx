import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getChapters, getProject } from '@/lib/repo/writing';
import { listEnabledRules } from '@/lib/repo/rules';
import { listExperiments } from '@/lib/repo/ablation';
import { listWritingOutputs } from '@/lib/repo/writing-outputs';
import { listWorks } from '@/lib/repo/growth';
import { AblationList } from '@/components/features/AblationList';
import { EvaluationPanel } from '@/components/features/EvaluationPanel';
import { ToolPageHeader } from '@/components/features/ToolPageHeader';

export const metadata: Metadata = { title: '写作规则消融实验' };

type Props = { params: Promise<{ id: string }> };

export default async function AblationPage({ params }: Props) {
  const { id } = await params;
  const ownerId = await requireOwnerId();
  const project = await getProject(ownerId, id);
  if (!project) notFound();
  const [rules, chapters, experiments, works, outputs] = await Promise.all([
    listEnabledRules(ownerId, id),
    getChapters(ownerId, id),
    listExperiments(ownerId, id),
    listWorks(ownerId, id),
    listWritingOutputs(ownerId, id),
  ]);
  return (
    <section style={{ marginTop: 18, display: 'grid', gap: 14 }}>
      <ToolPageHeader
        eyebrow="ABLATION / 写作规则实验"
        title="这条规则，真的适合你吗"
        description="一次只关一条规则，看看变化。原稿全程只读，实验版存在独立副本里；你决定要不要应用。"
        backTo={`/studio/${id}/workbench`}
      />
      <AblationList
        projectId={id}
        rules={rules.map((r) => ({ id: r.uuid ?? r.id, name: r.name }))}
        chapters={chapters
          .filter((c) => c.body.trim().length > 0)
          .map((c) => ({ id: c.id, label: `第 ${c.idx} 章 · ${c.title || '未命名'}` }))}
        works={works.map((w) => ({ id: w.id, title: w.title }))}
        experiments={experiments.map((e) => ({
          id: e.id,
          ruleId: e.ruleId,
          status: e.status,
          multiVariable: e.multiVariable,
          decidedVariant: e.decidedVariant,
          createdAt: e.createdAt.toISOString(),
        }))}
      />
      <EvaluationPanel
        projectId={id}
        outputs={outputs.map((o) => ({ id: o.id, title: o.title, form: o.contentForm }))}
      />
    </section>
  );
}
