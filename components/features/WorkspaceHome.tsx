import Link from 'next/link';
import { ContinueWritingPanel } from '@/components/features/ContinueWritingPanel';
import { DailyCapture } from '@/components/features/DailyCapture';
import { ProjectStatusList } from '@/components/features/ProjectStatusList';
import { ReminderNudge } from '@/components/features/ReminderNudge';
import { TopicCapture } from '@/components/features/TopicCapture';
import type { HomeSnapshot } from '@/lib/repo/home';

/**
 * 老用户工作台：首屏焦点是快速记录，其下是各项目真实状态与继续入口。
 * 服务端组件，所有数据来自 getHomeSnapshot()，不在客户端重复拉取。
 */
export function WorkspaceHome({ snapshot }: { snapshot: HomeSnapshot }) {
  const { stats, signals, projects } = snapshot;

  return (
    <main className="shell ws-page">
      <div className="inst-topbar ws-topbar">
        <span className="inst-topbar-id">WENGAO / WORKSPACE</span>
        <span className="inst-topbar-status">
          <i className="inst-dot" aria-hidden="true" />
          {String(projects.length).padStart(2, '0')} 个项目 · 累计 {stats.totalEntries} 笔记录
        </span>
      </div>

      <ReminderNudge />

      {/* 焦点：快速记录。整页最先出现、视觉最重的一块。 */}
      <section className="ws-focus" aria-labelledby="ws-capture-title">
        <div className="ws-focus-head">
          <div>
            <p className="eyebrow">TODAY / 快速记录</p>
            <h1 id="ws-capture-title">今天，先记一笔。</h1>
            <p className="small muted">
              一句话也算完成。
              {stats.todayRecorded ? '今天已经记过了。' : '今天还没记。'}
            </p>
          </div>
          <div className="ws-focus-stats">
            <div>
              <strong className="mono">{String(stats.totalEntries).padStart(2, '0')}</strong>
              <span className="inst-k">累计记录</span>
            </div>
            <div>
              <strong className="mono">{String(stats.recordedDays).padStart(2, '0')}</strong>
              <span className="inst-k">记录天数</span>
            </div>
          </div>
        </div>
        <DailyCapture compact />
        <div className="ws-quick-links">
          <Link className="inst-btn inst-btn-ghost" href="/journal">看我的记录 →</Link>
          <Link className="inst-btn inst-btn-ghost" href="/journal/weekly">每周回顾 →</Link>
        </div>
      </section>

      <section className="ws-section" aria-labelledby="ws-carry-title">
        <div className="ws-section-head">
          <h2 id="ws-carry-title">接着上次写</h2>
          <Link className="small" href="/tasks">全部写作任务 →</Link>
        </div>
        <ContinueWritingPanel />
      </section>

      <section className="ws-section" aria-labelledby="ws-projects-title">
        <div className="ws-section-head">
          <h2 id="ws-projects-title">项目状态</h2>
          <div className="ws-section-actions">
            <span className="small muted">{signals.writingOutputCount} 篇写作任务</span>
            <Link className="small" href="/studio">全部项目 →</Link>
          </div>
        </div>
        <ProjectStatusList projects={projects} />
      </section>

      <section className="ws-section" aria-labelledby="ws-topic-title">
        <div className="ws-section-head">
          <h2 id="ws-topic-title">记一个选题</h2>
          <Link className="small" href="/topics">选题库（{signals.topicCount}）→</Link>
        </div>
        <TopicCapture compact />
      </section>

      <section className="ws-section ws-section-last">
        <div className="ws-end">
          <Link className="inst-btn" href="/studio/new">新建一本 →</Link>
          <Link className="inst-btn inst-btn-ghost" href="/about">怎么用 →</Link>
        </div>
      </section>
    </main>
  );
}
