import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getChapters, getProject } from '@/lib/repo/writing';
import { listEnabledRules } from '@/lib/repo/rules';
import { listExperiments } from '@/lib/repo/ablation';
import { listWorks } from '@/lib/repo/growth';
import { AblationList } from '@/components/features/AblationList';

export const metadata: Metadata = { title: '写作规则消融实验' };

type Props = { params: Promise<{ id: string }> };

export default async function AblationPage({ params }: Props) {
  const { id } = await params;
  const ownerId = await requireOwnerId();
  const project = await getProject(ownerId, id);
  if (!project) notFound();
  const [rules, chapters, experiments, works] = await Promise.all([
    listEnabledRules(ownerId, id),
    getChapters(id),
    listExperiments(ownerId, id),
    listWorks(ownerId, id),
  ]);
  return (
    <section style={{ marginTop: 18, display: 'grid', gap: 14 }}>
      <div className="inst-section-head">
        <span className="inst-k">ABLATION / 写作规则实验</span>
        <h2 className="display-sm" style={{ fontSize: 22 }}>这条规则，真的适合你吗</h2>
        <p className="small muted">
          一次只关一条规则，看看变化。原稿全程只读，实验版存在独立副本里；你决定要不要应用。
        </p>
      </div>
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
    </section>
  );
}
