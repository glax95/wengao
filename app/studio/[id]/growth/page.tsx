import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getProject } from '@/lib/repo/writing';
import {
  listWorks,
  listWorkMetrics,
  listGrowthExperiments,
} from '@/lib/repo/growth';
import { GrowthPanel } from '@/components/features/GrowthPanel';
import type { WorkView } from '@/components/features/growth-view';

export const metadata: Metadata = { title: '作品增长中心' };

type Props = { params: Promise<{ id: string }> };

export default async function GrowthPage({ params }: Props) {
  const { id } = await params;
  const ownerId = await requireOwnerId();
  const project = await getProject(ownerId, id);
  if (!project) notFound();

  const rows = await listWorks(ownerId, id);
  const works: WorkView[] = await Promise.all(
    rows.map(async (w) => ({
      id: w.id,
      projectId: w.projectId,
      title: w.title,
      summary: w.summary,
      hasRetrospective: w.retrospective.trim().length > 0,
      metricCount: (await listWorkMetrics(ownerId, w.id)).length,
      experimentCount: (await listGrowthExperiments(ownerId, w.id)).length,
      createdAt: w.createdAt.toISOString(),
    })),
  );

  return (
    <section style={{ marginTop: 18, display: 'grid', gap: 14 }}>
      <div className="inst-section-head">
        <span className="inst-k">GROWTH / 作品增长中心</span>
        <h2 className="display-sm" style={{ fontSize: 22 }}>发布之后，继续成长</h2>
        <p className="small muted">
          补录真实数据、AI 复盘、单变量增长实验。不同平台口径不同，不横向比较，不给综合分，不编造平台数字。
        </p>
      </div>
      <GrowthPanel projectId={id} initialWorks={works} />
    </section>
  );
}
