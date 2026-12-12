import type { Metadata } from 'next';
import Link from 'next/link';
import { requireOwnerId } from '@/lib/auth/session';
import { listOwnerWritingTasks } from '@/lib/repo/writing-carry';
import { contentFormLabel } from '@/lib/p11/taxonomy';
import { ToolPageHeader } from '@/components/features/ToolPageHeader';

export const metadata: Metadata = { title: '写作任务' };

const STATUS_LABELS: Record<string, string> = {
  draft: '草稿', writing: '写作中', auditing: '审校中', done: '已完成', archived: '已归档',
};

/** P13.5：跨项目查看全部未完成写作任务，入口来自首页接力。 */
export default async function TasksPage() {
  const ownerId = await requireOwnerId();
  const tasks = await listOwnerWritingTasks(ownerId);

  return (
    <main className="inst-shell">
      <ToolPageHeader
        eyebrow="TASKS / 写作接力"
        title="写作任务"
        description="这里只列进行中的写作任务。点开就能回到那一篇的正文。"
        backTo="/"
      />
      <section className="inst-section" aria-labelledby="tasks-list-title">
        <div className="inst-section-head">
          <span className="inst-k">IN PROGRESS / 进行中</span>
          <h2 id="tasks-list-title">全部写作任务</h2>
          <p>按最近编辑排序；创建时间不参与排序。</p>
        </div>
        {tasks.length === 0 ? (
          <p className="small muted">现在没有进行中的写作任务。<Link href="/studio/new">新建一个写作任务 →</Link></p>
        ) : (
          <div className="inst-constitution">
            {tasks.map((task) => (
              <div className="inst-rule-line" key={task.id}>
                <span className="inst-row-idx">{task.lastEditedAt.slice(5, 10)}</span>
                <span>
                  <strong>{task.title}</strong>
                  <br />
                  <span className="small muted">
                    {contentFormLabel(task.contentForm)} · {STATUS_LABELS[task.workflowStatus] ?? task.workflowStatus} · {task.blocks.length} 个正文块
                  </span>
                </span>
                <span style={{ marginLeft: 'auto' }}>
                  <Link className="inst-evidence" href={`/studio/${task.projectId}/outputs`}>继续 →</Link>
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
