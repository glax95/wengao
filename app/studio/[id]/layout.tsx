import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { requireOwnerId } from '@/lib/auth/session';
import { getBookForExport, getProject } from '@/lib/repo/writing';
import { StageNav } from '@/components/features/StageNav';

type Props = {
  children: ReactNode;
  params: Promise<{ id: string }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const ownerId = await requireOwnerId();
  const project = await getProject(ownerId, id);
  return { title: project?.title ?? '稿子' };
}

export default async function ProjectLayout({ children, params }: Props) {
  const { id } = await params;
  const ownerId = await requireOwnerId();
  const project = await getProject(ownerId, id);
  if (!project) notFound();

  // UX-2：五阶段条需要章节数与第一章 id（写作阶段入口），复用导出读模型。
  const book = await getBookForExport(ownerId, id);
  const chapters = book?.chapters ?? [];
  const firstChapterId = chapters.find((c) => c.idx === 1)?.id ?? chapters[0]?.id;

  return (
    <div className="shell" style={{ paddingTop: 20 }}>
      <Link href="/studio" className="btn btn-quiet" style={{ paddingLeft: 0 }}>
        ← 我的稿子
      </Link>

      {/* UX-7.4：项目信息合并成一个轻量工作栏，标题全页只出现一次；
          命题与框架收进一行小字，不再堆叠大标题、徽章与仪器标签。 */}
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, margin: '10px 0 14px', flexWrap: 'wrap' }}>
        <h1 className="display-sm" style={{ fontSize: 24, margin: 0 }}>
          {project.title}
        </h1>
        <span className="tiny muted" style={{ flex: 1, minWidth: 200 }}>
          {project.premise || '还没写命题，随时可去立项页补上。'}
        </span>
        {project.frameworkName && (
          <span className="tiny muted">框架：{project.frameworkName}</span>
        )}
      </div>

      <StageNav projectId={project.id} chapterCount={chapters.length} firstChapterId={firstChapterId} />
      {children}
    </div>
  );
}
