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
    <div className="shell" style={{ paddingTop: 26 }}>
      <Link href="/studio" className="tiny muted">
        ← 我的稿子
      </Link>
      <div
        style={{
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'space-between',
          gap: 18,
          marginTop: 14,
          marginBottom: 18,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <h1 className="display-sm" style={{ fontSize: 28 }}>
            {project.title}
          </h1>
          <p className="small" style={{ color: 'var(--ink-2)', marginTop: 6, maxWidth: '48em' }}>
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
