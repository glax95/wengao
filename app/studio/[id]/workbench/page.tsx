import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getProject, getBookForExport } from '@/lib/repo/writing';
import { ensureProjectRevision, listMessages, listIdeaCards } from '@/lib/repo/conversation';
import { DRIVE_LEVELS, type DriveLevel } from '@/lib/agent/types';
import { projectGaps } from '@/lib/coach/engine';
import { DriveControl } from '@/components/features/DriveControl';
import { WorkbenchShell } from '@/components/features/WorkbenchShell';
import type {
  ViewMessage,
  ViewIdea,
  ViewChapter,
} from '@/components/features/workbench-view';

type Props = { params: Promise<{ id: string }> };

export const metadata: Metadata = { title: '工作台' };

export default async function WorkbenchPage({ params }: Props) {
  const { id } = await params;
  const ownerId = await requireOwnerId();
  const project = await getProject(ownerId, id);
  if (!project) notFound();

  const gaps = projectGaps(project);
  const revision = await ensureProjectRevision(ownerId, id);
  const level: DriveLevel = DRIVE_LEVELS.includes(revision.driveLevel as DriveLevel)
    ? (revision.driveLevel as DriveLevel)
    : 'L3';

  // Q5：旧数据读取时映射、不物理回填。章节直接读旧表，新表只存对话与新增素材。
  const book = await getBookForExport(ownerId, id);
  const [rawMessages, rawIdeas] = await Promise.all([
    listMessages(ownerId, id),
    listIdeaCards(ownerId, id),
  ]);

  const messages: ViewMessage[] = rawMessages.map((m) => ({
    id: m.id,
    role: m.role as ViewMessage['role'],
    source: m.source,
    agentRole: m.agentRole,
    content: m.content,
    trace: m.trace,
    createdAt: m.createdAt.toISOString(),
  }));
  const ideas: ViewIdea[] = rawIdeas.map((c) => ({
    id: c.id,
    tag: c.tag,
    content: c.content,
    source: c.source,
    sourceRef: c.sourceRef,
    supports: c.supports,
    counter: c.counter,
    createdAt: c.createdAt.toISOString(),
    // 旧卡新增列为 NULL/默认，不改原话、不回填，只按读取值映射给前端。
    objectType: c.objectType ?? null,
    status: c.status ?? 'pending',
    confirmedRef: c.confirmedRef ?? '',
  }));
  const chapters: ViewChapter[] = (book?.chapters ?? []).map((c) => ({
    id: c.id,
    idx: c.idx,
    title: c.title,
    claim: c.claim,
    body: c.body,
    gap: c.gap,
  }));

  return (
    <section style={{ marginTop: 18, display: 'grid', gap: 14 }}>
      <div className="inst-section-head">
        <span className="inst-k">WORKBENCH / AI 原生思想写作工作台</span>
        <h2 className="display-sm" style={{ fontSize: 22 }}>{project.title}</h2>
        <p className="small muted">先把想法说出来，再决定谁来接手。四类来源分标签，每段草稿都能指回依据。</p>
      </div>

      {gaps.length > 0 && (
        <div className="coach-next" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ flex: 1, minWidth: 240 }}>
            <strong>地基还缺 {gaps.length} 项：</strong>
            {gaps.slice(0, 2).join('；')}
            {gaps.length > 2 ? ' 等' : ''}。不急着现在填。
          </span>
          <Link href={`/studio/${id}/setup`} className="btn btn-quiet">
            去补地基 →
          </Link>
        </div>
      )}

      <DriveControl projectId={id} level={level} />

      <WorkbenchShell
        projectId={id}
        initialMessages={messages}
        initialIdeas={ideas}
        chapters={chapters}
      />
    </section>
  );
}
