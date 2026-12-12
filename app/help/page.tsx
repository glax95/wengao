import type { Metadata } from 'next';
import Link from 'next/link';
import { HELP_TOPICS, HELP_VERSION, HELP_UPDATED_AT } from '@/lib/help/content';
import { ToolPageHeader } from '@/components/features/ToolPageHeader';

export const metadata: Metadata = { title: '帮助与指南', description: '按你要做的事组织的使用手册：从想法到作品、选题、写作任务、规则与数据保护。' };

export default function HelpPage() {
  return (
    <section style={{ marginTop: 18, display: 'grid', gap: 14 }}>
      <ToolPageHeader
        eyebrow="HELP / 使用手册"
        title="帮助与指南"
        description={`按你要做的事查，不用从头读到尾。内容版本 ${HELP_VERSION}，最后更新 ${HELP_UPDATED_AT}。`}
        backTo="/"
      />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))', gap: 12 }}>
        {HELP_TOPICS.map((topic, index) => (
          <article key={topic.id} className="card card-tight" style={{ padding: 16, display: 'grid', gap: 8 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
              <span className="mono tiny" style={{ color: 'var(--inst-green)' }}>{String(index + 1).padStart(2, '0')}</span>
              <h2 style={{ fontSize: 16 }}>{topic.title}</h2>
            </div>
            <p className="small muted">{topic.summary}</p>
            <details>
              <summary className="small" style={{ cursor: 'pointer' }}>展开细读</summary>
              <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
                {topic.sections.map((section) => (
                  <div key={section.heading}>
                    <p className="small"><strong>{section.heading}</strong></p>
                    <p className="small muted" style={{ marginTop: 3 }}>{section.body}</p>
                  </div>
                ))}
              </div>
            </details>
            <p className="tiny muted">适用：{topic.appliesTo} · {topic.version} · 更新 {topic.updatedAt}</p>
            <Link className="btn btn-quiet" href={topic.href}>打开相关页面 →</Link>
          </article>
        ))}
      </div>
      <p className="tiny muted">示例项目：<Link href="/help/demo">看一遍完整流程（演示内容，不进你的知识库）</Link></p>
    </section>
  );
}
