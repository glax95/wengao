import type { Metadata } from 'next';
import Link from 'next/link';
import { ToolPageHeader } from '@/components/features/ToolPageHeader';

export const metadata: Metadata = { title: '示例项目（演示内容）' };

/** 全程静态内容：不写库、不进个人知识检索，明确标识演示，不会被当成作者本人经历。 */
const STEPS = [
  { n: '01', title: '记一句想法', body: '「AI 工具为什么买了却没提高效率？」——这就是一条待整理选题，不需要填形态、读者或渠道。' },
  { n: '02', title: '按规则打磨', body: '系统问：真正的问题是什么？你有什么别人没有的经历？答完才形成核心问题与角度。' },
  { n: '03', title: '作者确认入选', body: '你认可这个方向，标记为「已入选」。系统不会替你决定。' },
  { n: '04', title: '一题多作', body: '同一选题派生公众号长文与 60 秒口播：内容形态、目的、渠道各自不同，正文互不影响。' },
  { n: '05', title: '沉淀与复用', body: '写作中你确认过的观点成为思想资产；下次选选题时，它们会带着来源被检索到。' },
];

export default function DemoPage() {
  return (
    <section style={{ marginTop: 18, display: 'grid', gap: 14 }}>
      <ToolPageHeader
        eyebrow="DEMO / 演示内容"
        title="示例项目"
        description="下面全是演示内容，不写入你的选题库或知识库，也不会被 AI 当成你本人的经历。"
        backTo="/help"
      />
      <div className="card" style={{ padding: 18, borderLeft: '3px solid var(--inst-amber)' }}>
        <p className="small"><strong>演示标识：</strong>本页所有文字都是产品说明用的假想例子，不代表任何真实作者的观点、经历或数据。</p>
      </div>
      <div style={{ display: 'grid', gap: 10 }}>
        {STEPS.map((step) => (
          <div key={step.n} className="card card-tight" style={{ padding: 14, display: 'flex', gap: 12, alignItems: 'baseline' }}>
            <span className="mono tiny" style={{ color: 'var(--inst-green)' }}>{step.n}</span>
            <div>
              <p className="small"><strong>{step.title}</strong></p>
              <p className="small muted" style={{ marginTop: 4 }}>{step.body}</p>
            </div>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <Link className="btn btn-primary" href="/topics">自己试一次：记一句想法 →</Link>
        <Link className="btn btn-quiet" href="/help">回帮助中心</Link>
      </div>
    </section>
  );
}
