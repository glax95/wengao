import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { requireOwnerId } from '@/lib/auth/session';
import { getProject } from '@/lib/repo/writing';
import { StageTabs } from '@/components/features/StageTabs';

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

  return (
    <div className="shell" style={{ paddingTop: 20 }}>
      <div className="inst-topbar" style={{ margin: '-20px -28px 20px' }}>
        <span className="inst-topbar-id">WENGAO / PROJECT {id.slice(0, 4).toUpperCase()}</span>
        <span className="inst-topbar-status">
          <i className="inst-dot" aria-hidden="true" />
          {project.frameworkName ? `FRAMEWORK / ${project.frameworkName}` : 'FRAMEWORK / UNSET'}
        </span>
      </div>

      <Link href="/studio" className="btn btn-quiet" style={{ paddingLeft: 0 }}>
        ← 我的稿子
      </Link>

      <div
        style={{
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'space-between',
          gap: 18,
          margin: '14px 0 18px',
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h1 className="display-sm" style={{ fontSize: 28 }}>
            {project.title}
          </h1>
          <p className="small" style={{ color: 'var(--inst-dim)', marginTop: 6, maxWidth: '48em' }}>
            {project.premise || '命题还没写。立项页第一项就是它。'}
          </p>
        </div>
        <span className="badge">
          {project.frameworkName ? `框架「${project.frameworkName}」` : '框架未定'}
        </span>
      </div>

      <StageTabs projectId={project.id} />
      {children}
    </div>
  );
}
