import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getProject } from '@/lib/repo/writing';
import { listKnowledgeSources } from '@/lib/repo/conversation';
import { KnowledgePanel } from '@/components/features/KnowledgePanel';
import { IdeaRelationsPanel } from '@/components/features/IdeaRelationsPanel';
import { StylePreferencesPanel } from '@/components/features/StylePreferencesPanel';
import { ToolPageHeader } from '@/components/features/ToolPageHeader';
import { CHANNEL_FAMILIES, CONTENT_FORMS, PURPOSES } from '@/lib/p11/taxonomy';

export const metadata: Metadata = { title: '知识库' };

type Props = { params: Promise<{ id: string }> };

export default async function KnowledgePage({ params }: Props) {
  const { id } = await params;
  const ownerId = await requireOwnerId();
  const project = await getProject(ownerId, id);
  if (!project) notFound();

  // 仓储返回的安全字段，显式挑选，凭证密文绝不进页面
  const raw = await listKnowledgeSources(ownerId, id);
  const sources = raw.map((s) => ({
    id: s.id,
    name: s.name,
    kind: s.kind,
    enabled: s.enabled,
    contentLength: s.content.length,
    createdAt: s.createdAt.toISOString(),
  }));

  return (
    <section style={{ marginTop: 18, display: 'grid', gap: 14 }}>
      <ToolPageHeader
        eyebrow="KNOWLEDGE / 个人知识接入"
        title="知识库"
        description="粘贴资料、上传文本或登记外部知识库连接。每条素材都保留出处，研究员检索时带来源与反证，不凭空编引用。"
        backTo={`/studio/${id}/workbench`}
      />
      <KnowledgePanel projectId={id} initialSources={sources} />
      <div
        id="knowledge-closure"
        style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 14, alignItems: 'start' }}
      >
        <IdeaRelationsPanel projectId={id} />
        <div id="style-preferences">
          <StylePreferencesPanel
            projectId={id}
            forms={CONTENT_FORMS.map((item) => ({ id: item.id, label: item.label }))}
            purposes={PURPOSES.map((item) => ({ id: item.id, label: item.label }))}
            channels={CHANNEL_FAMILIES.map((item) => ({ id: item.id, label: item.label }))}
          />
        </div>
      </div>
    </section>
  );
}
