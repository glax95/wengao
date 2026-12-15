import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getTopic, listPossibleDuplicates } from '@/lib/repo/topics';
import { listProjects } from '@/lib/repo/writing';
import { listTopicTasks } from '@/lib/repo/topic-tasks';
import { topicStatusLabel } from '@/lib/p12/topic-status';
import { TopicDetailPanel } from '@/components/features/TopicDetailPanel';
import { ToolPageHeader } from '@/components/features/ToolPageHeader';

export const metadata: Metadata = { title: '选题详情' };

export default async function TopicDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ownerId = await requireOwnerId();
  const topic = await getTopic(ownerId, id);
  if (!topic) notFound();
  const [duplicates, projects, taskLinks] = await Promise.all([
    listPossibleDuplicates(ownerId, topic.dedupeHash, topic.id),
    listProjects(ownerId),
    listTopicTasks(ownerId, id),
  ]);

  return (
    <section style={{ marginTop: 18, display: 'grid', gap: 14 }}>
      <ToolPageHeader
        eyebrow="TOPIC / 选题打磨"
        title={topic.title || '未命名选题'}
        description={`当前状态：${topicStatusLabel(topic.status)}。原始想法始终原样保留，AI 只能补充建议。`}
        backTo="/topics"
      />
      <TopicDetailPanel
        topic={{
          id: topic.id,
          rawInput: topic.rawInput,
          title: topic.title,
          summary: topic.summary,
          coreQuestion: topic.coreQuestion,
          coreAngle: topic.coreAngle,
          intendedAudience: topic.intendedAudience,
          valueProposition: topic.valueProposition,
          status: topic.status,
          sourceType: topic.sourceType,
          suggestedContentForms: topic.suggestedContentForms,
          suggestedChannels: topic.suggestedChannels,
          evidenceGaps: topic.evidenceGaps,
          ownerConfirmedFields: topic.ownerConfirmedFields,
          createdAt: topic.createdAt.toISOString(),
        }}
        possibleDuplicates={duplicates.map((d) => ({ id: d.id, title: d.title, rawInput: d.rawInput }))}
        projects={projects.map((p) => ({ id: p.id, title: p.title }))}
        projectId={topic.scopeProjectId ?? projects[0]?.id ?? ''}
        tasks={taskLinks.map((link) => ({
          id: link.output.id,
          title: link.output.title,
          contentForm: link.output.contentForm,
          primaryPurpose: link.output.primaryPurpose,
          channelFamily: link.output.channelFamily,
          workflowStatus: link.output.workflowStatus,
          projectId: link.output.projectId,
          confirmedFields: (link.link.sourceSnapshot as { confirmedFields?: string[] })?.confirmedFields ?? [],
        }))}
      />
    </section>
  );
}
