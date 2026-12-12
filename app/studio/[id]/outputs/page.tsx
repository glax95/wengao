import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getProject } from '@/lib/repo/writing';
import { listWritingOutputs } from '@/lib/repo/writing-outputs';
import { getResolvedProfileSnapshot } from '@/lib/repo/profile-snapshots';
import { ProfileCatalogPanel } from '@/components/features/ProfileCatalogPanel';
import { WritingOutputsPanel } from '@/components/features/WritingOutputsPanel';
import { OutputExtractionSection } from '@/components/features/OutputExtractionSection';
import { ToolPageHeader } from '@/components/features/ToolPageHeader';
import { contentFormLabel } from '@/lib/p11/taxonomy';

export const metadata: Metadata = { title: '内容作品' };

type Props = { params: Promise<{ id: string }> };

export default async function OutputsPage({ params }: Props) {
  const { id } = await params;
  const ownerId = await requireOwnerId();
  const project = await getProject(ownerId, id);
  if (!project) notFound();
  const outputs = await listWritingOutputs(ownerId, id);
  const resolved = await Promise.all(
    outputs.map(async (output) => {
      const snapshot = output.latestResolvedProfileId
        ? await getResolvedProfileSnapshot(ownerId, output.latestResolvedProfileId)
        : null;
      const conflicts = Array.isArray(snapshot?.generationParams?.p11Conflicts)
        ? (snapshot?.generationParams?.p11Conflicts as unknown[])
            .filter((v): v is string => typeof v === 'string')
        : [];
      return {
        id: output.id,
        title: output.title,
        contentForm: output.contentForm,
        primaryPurpose: output.primaryPurpose,
        channelFamily: output.channelFamily,
        workflowStatus: output.workflowStatus,
        createdAt: output.createdAt.toISOString(),
        ruleCount: snapshot?.rulesJson.length ?? 0,
        toolCount: snapshot?.toolsJson.length ?? 0,
        conflicts,
      };
    }),
  );
  return (
    <section style={{ marginTop: 18, display: 'grid', gap: 14 }}>
      <ToolPageHeader
        eyebrow="OUTPUTS / 多形态创作"
        title="内容作品"
        description="同一主题项目下可创建长文、口播、课程等互相独立的作品。各自保留 Profile、正文版本与导出；思想资产仍来自原项目，旧章节原样在工作台编辑。"
        backTo={`/studio/${id}/workbench`}
      />
      <ProfileCatalogPanel />
      <WritingOutputsPanel
        projectId={id}
        initialOutputs={resolved}
      />
      <OutputExtractionSection
        projectId={id}
        outputs={resolved.map((output) => ({
          id: output.id,
          title: output.title,
          contentFormLabel: contentFormLabel(output.contentForm),
        }))}
      />
    </section>
  );
}
