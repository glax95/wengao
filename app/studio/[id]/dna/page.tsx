import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getProject } from '@/lib/repo/writing';
import { getStyleProfile } from '@/lib/repo/growth';
import { DnaPanel } from '@/components/features/DnaPanel';
import { ToolPageHeader } from '@/components/features/ToolPageHeader';

export const metadata: Metadata = { title: '写作 DNA' };

type Props = { params: Promise<{ id: string }> };

export default async function DnaPage({ params }: Props) {
  const { id } = await params;
  const ownerId = await requireOwnerId();
  const project = await getProject(ownerId, id);
  if (!project) notFound();

  const profile = await getStyleProfile(ownerId);
  return (
    <section style={{ marginTop: 18, display: 'grid', gap: 14 }}>
      <ToolPageHeader
        eyebrow="DNA / 个人写作画像"
        title="我的写作 DNA"
        description="语言习惯、表达方式、文章结构、思想特点、个人特色——五维都从你写下的真实文本统计，不聚合总分。"
        backTo={`/studio/${id}/workbench`}
      />
      <DnaPanel
        projectId={id}
        initialProfile={{ dimensions: profile.dimensions, evidence: profile.evidence, updatedAt: profile.updatedAt.toISOString() }}
      />
    </section>
  );
}
