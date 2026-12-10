import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getProject } from '@/lib/repo/writing';
import { listKnowledgeSources } from '@/lib/repo/conversation';
import { KnowledgePanel } from '@/components/features/KnowledgePanel';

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
      <div className="inst-section-head">
        <span className="inst-k">KNOWLEDGE / 个人知识接入</span>
        <h2 className="display-sm" style={{ fontSize: 22 }}>知识库</h2>
        <p className="small muted">
          粘贴资料、上传文本或登记外部知识库连接。每条素材都保留出处，研究员检索时带来源与反证，不凭空编引用。
        </p>
      </div>
      <KnowledgePanel projectId={id} initialSources={sources} />
    </section>
  );
}
