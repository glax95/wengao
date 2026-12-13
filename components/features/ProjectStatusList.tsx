import Link from 'next/link';
import { formatRelative } from '@/lib/format';
import type { ProjectHomeItem } from '@/lib/repo/home';

/** 工作台「各项目状态」：真实项目 + 真实写作输出数，只给继续入口，不编造进度。 */
export function ProjectStatusList({ projects }: { projects: ProjectHomeItem[] }) {
  if (projects.length === 0) {
    return (
      <div className="card" style={{ padding: 22 }}>
        <p style={{ fontSize: 17, marginBottom: 8 }}>还没有项目。</p>
        <p className="small muted" style={{ marginBottom: 16 }}>
          立项大约十分钟：定命题、读者、承诺，再选一个模型类型。
        </p>
        <Link className="btn btn-primary" href="/studio/new">新建一本 →</Link>
      </div>
    );
  }

  return (
    <ul className="ws-projects">
      {projects.map((project) => (
        <li className="ws-project" key={project.id}>
          <div className="ws-project-main">
            <div className="ws-project-head">
              <span className="badge">{project.statusLabel}</span>
              <span className="small muted">更新于 {formatRelative(new Date(project.updatedAt))}</span>
            </div>
            <h3>{project.title}</h3>
            {project.premise && <p className="small muted">{project.premise}</p>}
            <p className="small muted">
              {project.activeOutputCount > 0
                ? `${project.activeOutputCount} 篇写作任务 · 最近《${project.latestOutputTitle ?? '未命名'}》`
                : '还没有写作任务'}
            </p>
          </div>
          <Link className="btn" href={project.entryHref}>继续 →</Link>
        </li>
      ))}
    </ul>
  );
}
