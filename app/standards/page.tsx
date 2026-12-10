import type { Metadata } from 'next';
import Link from 'next/link';
import { EDITORIAL_RULES } from '@/lib/standard/rules';
import { MECHANICAL_GATES } from '@/lib/standard/gates';
import { COACH_CONSTITUTION } from '@/lib/coach/engine';

export const metadata: Metadata = {
  title: '预置出版硬标准',
  description:
    '一章一个主张、给机制、证据可追溯、一个能复用的框架、写清边界、结构递进、说人话、独立审校。每一条都写清了怎么验。',
};

/** 一条标准的判定行：编号、名称、可检测信号、判定方式与判据入口。 */
function RuleRow({ index, name, check, status }: { index: number; name: string; check: string; status: string }) {
  const waiting = status === 'IN AUDIT';
  return (
    <div className="inst-row">
      <span className="inst-row-idx">{String(index).padStart(2, '0')}</span>
      <span className="inst-row-name">{name}</span>
      <span className="inst-row-check">{check}</span>
      <span className={`inst-row-flag ${waiting ? 'wait' : 'on'}`}>
        <span className="inst-flag-value">
          <i aria-hidden="true" />
          {status}
        </span>
        <a className="inst-evidence" href={`#rule-${index}`} aria-label={`查看第 ${index} 条的判据`}>
          查判据 →
        </a>
      </span>
    </div>
  );
}

export default function StandardsPage() {
  return (
    <div className="instrument-page">
      <main>
        {/* 手机常驻主动作：仪器屏在窄屏要滚动才能看完，入口固定在底部 */}
        <div className="inst-sticky">
          <Link href="/studio/new" className="inst-btn">
            按预置规则写一本<span aria-hidden="true">→</span>
          </Link>
        </div>

        {/* 顶栏：仪器状态行 */}
        <div className="inst-topbar">
          <span className="inst-topbar-id">WENGAO / STANDARD ENGINE</span>
          <span className="inst-topbar-status">
            <i className="inst-dot" aria-hidden="true" />
            8 PRESET RULES · AUDIT READY · V1.0
          </span>
        </div>

        {/* 首屏：画面即界面，第一眼是预置规则读数 */}
        <section className="inst-screen" aria-labelledby="inst-title">
          <aside className="inst-rail">
            <span className="inst-k">HARD RULES</span>
            <strong className="inst-num">
              08<small>/08</small>
            </strong>
            <p className="inst-rail-note">
              预置起点
              <br />
              可增删启停
              <br />
              写后判定
            </p>
            <div className="inst-meter" aria-hidden="true">
              <i />
            </div>
            <span className="inst-k">EVIDENCE REQUIRED</span>
          </aside>

          <div className="inst-main">
            <div className="inst-head">
              <h1 id="inst-title">
                预置出版硬标准<em>DEFAULT_RULES[]</em>
              </h1>
              <span className="inst-k">CHECKABLE / NOT ASPIRATIONAL</span>
            </div>

            <div className="inst-rows">
              {EDITORIAL_RULES.map((rule, i) => (
                <RuleRow
                  key={rule.id}
                  index={i + 1}
                  name={rule.name}
                  check={rule.check}
                  status={rule.stage === 'audit' ? 'IN AUDIT' : 'PASS / FAIL'}
                />
              ))}
            </div>

            <div className="inst-foot">
              <Link href="/studio/new" className="inst-btn">
                按预置规则写一本<span aria-hidden="true">→</span>
              </Link>
              <p className="inst-footnote">
                每条都写了怎么验、教练会问什么。点右侧「查判据」看原文。
              </p>
            </div>
          </div>
        </section>

        <p className="inst-caption">
          WENGAO://STANDARDS — NO TOTAL SCORE, ONLY PASS / FAIL WITH EVIDENCE
        </p>

        {/* 预置规则详情：每条展开要求、验法、教练提问与依据，仍用读数屏语法 */}
        <section className="inst-section" aria-labelledby="inst-detail-title">
          <div className="inst-section-head">
            <span className="inst-k">SECTION 02 / RULE DETAIL</span>
            <h2 id="inst-detail-title">每条标准，判据写在下面。</h2>
            <p>写之前是提示词里的硬要求，写完之后逐条判定，没过就照写进报告。</p>
          </div>

          <div className="inst-details">
            {EDITORIAL_RULES.map((rule, i) => (
              <article className="inst-detail" id={`rule-${i + 1}`} key={rule.id}>
                <div className="inst-detail-head">
                  <span className="inst-row-idx">{String(i + 1).padStart(2, '0')}</span>
                  <h3>{rule.name}</h3>
                  <span className="inst-stage">{rule.stage.toUpperCase()}</span>
                </div>
                <p className="inst-plain">{rule.plain}</p>
                <dl className="inst-spec">
                  <div>
                    <dt>要求</dt>
                    <dd>{rule.rule}</dd>
                  </div>
                  <div>
                    <dt>怎么验</dt>
                    <dd>{rule.check}</dd>
                  </div>
                  <div>
                    <dt>教练会问</dt>
                    <dd className="inst-ask">{rule.ask[0]}</dd>
                  </div>
                </dl>
                <p className="inst-origin">依据 / {rule.origin}</p>
              </article>
            ))}
          </div>
        </section>

        {/* 机械门禁：能数出来的，不靠感觉 */}
        <section className="inst-section" id="gates" aria-labelledby="inst-gate-title">
          <div className="inst-section-head">
            <span className="inst-k">SECTION 03 / MECHANICAL GATES</span>
            <h2 id="inst-gate-title">能数出来的，就不靠感觉。</h2>
            <p>
              八条标准负责「写得好不好」，机械门禁负责「有没有漏写」。两者不能互相替代：全库审计通过，不代表这一章没缺失效条件。
            </p>
          </div>
          <div className="inst-gate-panel">
            <div className="inst-gate-count">
              <strong>{String(MECHANICAL_GATES.length).padStart(2, '0')}</strong>
              <span className="inst-k">MECHANICAL CHECKS</span>
              <p>能数出来的，不靠感觉；逐条给阈值，不替你放行。</p>
            </div>
            <div className="inst-gates">
              {MECHANICAL_GATES.map((gate, i) => (
                <div className="inst-gate" key={gate.label}>
                  <span className="inst-row-idx">{String(i + 1).padStart(2, '0')}</span>
                  <span className="inst-gate-label">{gate.label}</span>
                  <span className="inst-gate-threshold">{gate.threshold}</span>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 教练守则：被允许做什么 */}
        <section className="inst-section" aria-labelledby="inst-coach-title">
          <div className="inst-section-head">
            <span className="inst-k">SECTION 04 / COACH CONSTITUTION</span>
            <h2 id="inst-coach-title">它被允许做什么，写在这里。</h2>
          </div>
          <div className="inst-constitution">
            {COACH_CONSTITUTION.map((line, i) => (
              <div className="inst-rule-line" key={line}>
                <span className="inst-row-idx">{String(i + 1).padStart(2, '0')}</span>
                <span>{line}</span>
              </div>
            ))}
          </div>
          <p className="inst-caption">
            这不是提示词里的君子协定：每条 AI 草稿都带来源与 trace，指不回你的原话、素材或规则就不落库。
          </p>
        </section>

        <section className="inst-end">
          <div>
            <span className="inst-k">READY TO WRITE</span>
            <h2>稿子还是你自己写。</h2>
          </div>
          <div className="inst-end-actions">
            <Link href="/studio/new" className="inst-btn">
              开始我的第一本<span aria-hidden="true">→</span>
            </Link>
            <Link href="/about" className="inst-btn inst-btn-ghost">
              为什么不代写<span aria-hidden="true">↗</span>
            </Link>
          </div>
        </section>
      </main>
    </div>
  );
}
