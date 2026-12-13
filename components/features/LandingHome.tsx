import Link from 'next/link';
import { FirstVisitGuide } from '@/components/features/FirstVisitGuide';
import { LandingRuleCatalog } from '@/components/features/LandingRuleCatalog';
import { LANDING_MODES, LANDING_STEPS, LANDING_NOT_DOING } from '@/lib/home/landing-content';

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000';


/** 新用户落地页：只讲清楚「这是什么、怎么走完一次」，不放工作台功能。 */
export function LandingHome() {
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: '问稿',
    applicationCategory: 'WritingApplication',
    operatingSystem: 'Web',
    description: '按出版硬标准提问、质疑、量门禁与审校的写作教练，不生成任何正文。',
    url: siteUrl,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'CNY' },
  };

  return (
    <main className="instrument-page">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />

      <div className="inst-sticky">
        <Link href="/studio/new" className="inst-btn">
          开始我的第一本<span aria-hidden="true">→</span>
        </Link>
      </div>

      <div className="inst-topbar">
        <span className="inst-topbar-id">WENGAO / WRITING COACH</span>
        <span className="inst-topbar-status">
          <i className="inst-dot" aria-hidden="true" />
          8 RULES LOADED · AI NATIVE WORKSPACE · V1.0
        </span>
      </div>

      <section className="inst-screen" aria-labelledby="home-title">
        <aside className="inst-rail">
          <span className="inst-k">COACH-WRITTEN TEXT</span>
          <strong className="inst-num">
            00<small>/字</small>
          </strong>
          <p className="inst-rail-note">
            可溯源
            <br />
            可追问
            <br />
            不打分
          </p>
          <div className="inst-meter" aria-hidden="true">
            <i />
          </div>
          <span className="inst-k">QUESTION MODE</span>
        </aside>

        <div className="inst-main">
          <div className="inst-head">
            <h1 id="home-title">
              把想法说出来。<em>AI 帮你整理成稿。</em>
            </h1>
            <span className="inst-k">CHECKABLE / NOT ASPIRATIONAL</span>
          </div>

          <div className="inst-rows">
            {LANDING_MODES.map((mode) => (
              <div className="inst-row" key={mode.idx}>
                <span className="inst-row-idx">{mode.idx}</span>
                <span className="inst-row-name">{mode.name}</span>
                <span className="inst-row-check">{mode.check}</span>
                <span className={`inst-row-flag ${mode.wait ? 'wait' : ''}`}>
                  <span className="inst-flag-value">
                    <i aria-hidden="true" />
                    {mode.status}
                  </span>
                  <Link className="inst-evidence" href={mode.href}>
                    看做法 →
                  </Link>
                </span>
              </div>
            ))}
          </div>

          <div className="inst-foot">
            <Link href="/studio/new" className="inst-btn">
              开始我的第一本<span aria-hidden="true">→</span>
            </Link>
            <p className="inst-footnote">
              稿子里不会出现一个不是你写的句子。写不下去，通常不是文笔问题，是还没想清楚。
            </p>
          </div>
        </div>
      </section>

      <p className="inst-caption">WENGAO://HOME — QUESTIONS, NOT SENTENCES</p>

      <FirstVisitGuide />

      <section className="inst-section" aria-labelledby="steps-title">
        <div className="inst-section-head">
          <span className="inst-k">SECTION 02 / WORKFLOW</span>
          <h2 id="steps-title">一次只做一件事。</h2>
          <p>五步走完，你手里会有一本自己写的稿子和一份不替你说好话的审校报告。</p>
        </div>
        <div className="inst-constitution">
          {LANDING_STEPS.map((step) => (
            <div className="inst-rule-line" key={step.n}>
              <span className="inst-row-idx">{step.n}</span>
              <span>
                <strong>{step.name}</strong> · {step.text}
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="inst-section" aria-labelledby="rules-title">
        <div className="inst-section-head">
          <span className="inst-k">SECTION 03 / HARD RULES</span>
          <h2 id="rules-title">每条都能判 false。</h2>
          <p>首次进入给你八条预置规则；每本书可以关掉不需要的，也可以加自己的。点进标准页看预置规则怎么验。</p>
        </div>
        <LandingRuleCatalog />
      </section>
      <section className="inst-section" aria-labelledby="dont-title">
        <div className="inst-section-head">
          <span className="inst-k">SECTION 04 / EXCLUSIONS</span>
          <h2 id="dont-title">不做的三件事。</h2>
        </div>
        <div className="inst-constitution">
          {LANDING_NOT_DOING.map((item, i) => (
            <div className="inst-rule-line" key={item.title}>
              <span style={{ color: 'var(--inst-coral)' }} aria-hidden="true">
                ×
              </span>
              <span>
                <strong>{item.title}</strong> · {item.text}
              </span>
              <span className="inst-k" style={{ marginLeft: 'auto' }}>
                0{i + 1}
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="inst-end">
        <div>
          <span className="inst-k">READY TO WRITE</span>
          <h2>先说出想法，再一起写成稿。</h2>
        </div>
        <div className="inst-end-actions">
          <Link href="/studio/new" className="inst-btn">
            开始写起来<span aria-hidden="true">→</span>
          </Link>
          <Link href="/about" className="inst-btn inst-btn-ghost">
            它怎么想<span aria-hidden="true">↗</span>
          </Link>
        </div>
      </section>
    </main>
  );
}
