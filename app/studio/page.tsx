import type { Metadata } from 'next';
import Link from 'next/link';
import { requireOwnerId } from '@/lib/auth/session';
import { listProjectsWithStats } from '@/lib/repo/writing';
import { formatHanCount, formatRelative } from '@/lib/format';

export const metadata: Metadata = {
  title: '我的稿子',
  description: '你正在写的书稿、章节进度与门禁状态。',
};

export default async function StudioPage() {
  const ownerId = await requireOwnerId();
  const projects = await listProjectsWithStats(ownerId);

  return (
    <main className="shell" style={{ padding: '44px 28px 80px' }}>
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
          <p className="eyebrow">工作台</p>
          <h1 className="display-sm" style={{ marginTop: 10 }}>
            我的稿子
          </h1>
          <p className="hint" style={{ marginTop: 8 }}>
            只有这个浏览器能看到这些稿子。没有账号，也没有云端同步到别人的机器。
          </p>
        </div>
        <Link className="btn btn-primary" href="/studio/new">
          新建一本
        </Link>
      </div>

      {projects.length === 0 ? (
        <div className="empty" style={{ marginTop: 32 }}>
          <p className="serif" style={{ fontSize: 19 }}>
            还没有稿子。
          </p>
          <p className="small muted" style={{ marginTop: 8, marginBottom: 20 }}>
            立项大约十分钟：定命题、读者、承诺，再选一个模型类型。
          </p>
          <Link className="btn btn-vermilion" href="/studio/new">
            开始立项
          </Link>
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
            gap: 16,
            marginTop: 30,
          }}
        >
          {projects.map((project) => {
            const ratio =
              project.chapterCount > 0 ? project.readyCount / project.chapterCount : 0;
            return (
              <Link
                key={project.id}
                href={`/studio/${project.id}`}
                className="card card-link"
                style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                  <h2 className="serif" style={{ fontSize: 18, lineHeight: 1.4 }}>
                    {project.title}
                  </h2>
                  <span className="tiny muted" style={{ whiteSpace: 'nowrap', paddingTop: 4 }}>
                    {formatRelative(project.updatedAt)}
                  </span>
                </div>
                <p
                  className="small"
                  style={{
                    color: 'var(--ink-2)',
                    lineHeight: 1.7,
                    display: '-webkit-box',
                    WebkitLineClamp: 2,
                    WebkitBoxOrient: 'vertical',
                    overflow: 'hidden',
                    minHeight: '3.4em',
                  }}
                >
                  {project.premise || '命题还没写。'}
                </p>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <span className="badge">{project.chapterCount} 章</span>
                  <span className="badge">{formatHanCount(project.hanCount)}</span>
                  {project.chapterCount > 0 ? (
                    <span className={`badge ${ratio === 1 ? 'badge-pass' : 'badge-fail'}`}>
                      门禁过 {project.readyCount}/{project.chapterCount}
                    </span>
                  ) : (
                    <span className="badge">还没立章</span>
                  )}
                </div>
                <div
                  style={{
                    height: 3,
                    background: 'var(--paper-sunk)',
                    borderRadius: 2,
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${Math.round(ratio * 100)}%`,
                      height: '100%',
                      background: ratio === 1 ? 'var(--jade)' : 'var(--vermilion)',
                    }}
                  />
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </main>
  );
}
