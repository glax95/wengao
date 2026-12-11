import type { Metadata } from 'next';
import Link from 'next/link';
import { requireOwnerId } from '@/lib/auth/session';
import { listProjectsWithStats } from '@/lib/repo/writing';
import { formatHanCount, formatRelative } from '@/lib/format';
import { ActionNotice } from '@/components/features/ActionNotice';

export const metadata: Metadata = {
  title: '我的稿子',
  description: '你正在写的书稿、章节进度与门禁状态。',
};

export default async function StudioPage({
  searchParams,
}: {
  searchParams: Promise<{ notice?: string; error?: string }>;
}) {
  const ownerId = await requireOwnerId();
  const projects = await listProjectsWithStats(ownerId);
  const { notice, error } = await searchParams;

  return (
    <main className="shell" style={{ padding: '28px 28px 80px' }}>
      <div className="inst-topbar" style={{ margin: '-28px -28px 24px' }}>
        <span className="inst-topbar-id">WENGAO / STUDIO</span>
        <span className="inst-topbar-status">
          <i className="inst-dot" aria-hidden="true" />
          LOCAL SESSION · {String(projects.length).padStart(2, '0')} PROJECTS
        </span>
      </div>

      <ActionNotice notice={notice} error={error} />

      <div
        style={{
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'space-between',
          gap: 16,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <p className="eyebrow">WORKSPACE / 01</p>
          <h1 className="display-sm" style={{ marginTop: 10 }}>
            我的稿子
          </h1>
          <p className="hint" style={{ marginTop: 8 }}>
            只有这个浏览器能看到这些稿子。没有账号，也没有云端同步到别人的机器。
          </p>
        </div>
        <Link className="btn btn-primary" href="/studio/new">
          新建一本 →
        </Link>
      </div>

      {projects.length === 0 ? (
        <div className="empty" style={{ marginTop: 28 }}>
          <p className="mono" style={{ fontSize: 22, color: 'var(--inst-green)' }}>
            00 / 00
          </p>
          <p style={{ fontSize: 18, marginTop: 8 }}>
            还没有稿子。
          </p>
          <p className="small muted" style={{ marginTop: 8, marginBottom: 20 }}>
            立项大约十分钟：定命题、读者、承诺，再选一个模型类型。
          </p>
          <Link className="btn btn-primary" href="/studio/new">
            开始立项 →
          </Link>
        </div>
      ) : (
        <div className="inst-details" style={{ marginTop: 24 }}>
          {projects.map((project) => {
            const ready = project.chapterCount > 0 ? project.readyCount / project.chapterCount : 0;
            const status = project.chapterCount === 0 ? 'NO CHAPTER' : ready === 1 ? 'GATES PASS' : 'IN AUDIT';
            return (
              <Link
                key={project.id}
                href={`/studio/${project.id}/workbench`}
                className="inst-detail"
                aria-label={`打开《${project.title}》`}
              >
                <div className="inst-detail-head">
                  <span className="inst-row-idx">{project.id.slice(0, 4).toUpperCase()}</span>
                  <h2 style={{ fontSize: 18 }}>{project.title}</h2>
                  <span className="inst-stage">{formatRelative(project.updatedAt)}</span>
                </div>
                <p className="inst-plain">{project.premise || '命题还没写。'}</p>
                <div
                  className="inst-spec"
                  style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12 }}
                >
                  <div>
                    <dt>章数</dt>
                    <dd className="mono">{String(project.chapterCount).padStart(2, '0')}</dd>
                  </div>
                  <div>
                    <dt>字数</dt>
                    <dd className="mono">{formatHanCount(project.hanCount)}</dd>
                  </div>
                  <div>
                    <dt>门禁</dt>
                    <dd className="mono" style={{ color: ready === 1 ? 'var(--inst-green)' : 'var(--inst-amber)' }}>
                      {project.readyCount}/{project.chapterCount}
                    </dd>
                  </div>
                </div>
                <p className="inst-origin" style={{ color: 'var(--inst-green)' }}>
                  [{status}] 打开稿子 →
                </p>
              </Link>
            );
          })}
        </div>
      )}
    </main>
  );
}
