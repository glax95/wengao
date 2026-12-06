import type { Metadata } from 'next';
import Link from 'next/link';
import { EDITORIAL_RULES } from '@/lib/standard/rules';
import { MECHANICAL_GATES } from '@/lib/standard/gates';
import { COACH_CONSTITUTION } from '@/lib/coach/engine';

export const metadata: Metadata = {
  title: '八条出版硬标准',
  description:
    '一章一个主张、给机制、证据可追溯、一个能复用的框架、写清边界、结构递进、说人话、独立审校。每一条都写清了怎么验。',
};

export default function StandardsPage() {
  return (
    <main className="shell-narrow" style={{ padding: '56px 28px 80px' }}>
      <p className="eyebrow">出版硬标准</p>
      <h1 className="display-sm" style={{ marginTop: 12 }}>
        八条标准，逐条能判 false。
      </h1>
      <p className="lede" style={{ marginTop: 16 }}>
        这八条来自对顶级非虚构方法论作品与两套出版制度的横向比较，收敛成能检查的规矩。它们不是「努力方向」——写之前是提示词里的硬要求，写完之后逐条判定，没过就照写进报告。
      </p>
      <p className="hint" style={{ marginTop: 12 }}>
        同一个文本源同时驱动三处：页面上的说法、教练的提问、门禁与审校的判定。任何一处脱节，这套标准就退化成营销话术。
      </p>

      <div style={{ marginTop: 36, display: 'flex', flexDirection: 'column', gap: 14 }}>
        {EDITORIAL_RULES.map((rule, i) => (
          <article className="card" key={rule.id}>
            <div style={{ display: 'flex', gap: 14, alignItems: 'baseline' }}>
              <span className="mono tiny muted">{String(i + 1).padStart(2, '0')}</span>
              <h2 className="serif" style={{ fontSize: 19 }}>
                {rule.name}
              </h2>
            </div>
            <p className="small" style={{ marginTop: 8, color: 'var(--ink-2)', lineHeight: 1.8 }}>
              {rule.plain}
            </p>
            <div
              style={{
                marginTop: 14,
                paddingTop: 14,
                borderTop: '1px solid var(--rule)',
                display: 'grid',
                gap: 10,
              }}
            >
              <p className="small">
                <span className="eyebrow" style={{ marginRight: 10 }}>
                  要求
                </span>
                {rule.rule}
              </p>
              <p className="small">
                <span className="eyebrow" style={{ marginRight: 10 }}>
                  怎么验
                </span>
                {rule.check}
              </p>
              <p className="small">
                <span className="eyebrow" style={{ marginRight: 10 }}>
                  教练会问
                </span>
                <span className="serif" style={{ color: 'var(--vermilion-deep)' }}>
                  {rule.ask[0]}
                </span>
              </p>
              <p className="tiny muted">依据：{rule.origin}</p>
            </div>
          </article>
        ))}
      </div>

      <section style={{ marginTop: 48 }}>
        <p className="eyebrow">机械红线</p>
        <h2 className="display-sm" style={{ marginTop: 10, marginBottom: 8 }}>
          能数出来的，就不靠感觉。
        </h2>
        <p className="small" style={{ color: 'var(--ink-2)', marginBottom: 18 }}>
          八条标准负责「写得好不好」，机械门禁负责「有没有漏写」。两者不能互相替代：全库审计通过，不代表这一章没缺失效条件。
        </p>
        <div className="gate-list">
          {MECHANICAL_GATES.map((gate) => (
            <div className="gate-item" key={gate.label} data-level="pass">
              <span className="gate-mark">·</span>
              <span className="gate-label">{gate.label}</span>
              <span className="gate-detail">{gate.threshold}</span>
            </div>
          ))}
        </div>
      </section>

      <section style={{ marginTop: 48 }}>
        <p className="eyebrow">教练守则</p>
        <h2 className="display-sm" style={{ marginTop: 10, marginBottom: 18 }}>
          它被允许做什么，写在这里。
        </h2>
        <div className="card" style={{ padding: '8px 24px' }}>
          {COACH_CONSTITUTION.map((line) => (
            <div className="list-row" key={line} style={{ alignItems: 'flex-start' }}>
              <span className="vermilion serif" aria-hidden="true">
                ●
              </span>
              <span className="small" style={{ color: 'var(--ink-2)', lineHeight: 1.8 }}>
                {line}
              </span>
            </div>
          ))}
        </div>
        <p className="hint" style={{ marginTop: 14 }}>
          这不是提示词里的君子协定：教练返回的数据结构里根本没有「正文」字段，所以它想代写也没有地方放。
        </p>
      </section>

      <div style={{ marginTop: 44, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <Link className="btn btn-primary" href="/studio/new">
          按这八条写一本
        </Link>
        <Link className="btn btn-ghost" href="/about">
          为什么不代写
        </Link>
      </div>
    </main>
  );
}
