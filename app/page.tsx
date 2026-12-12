import Link from 'next/link';
import { EDITORIAL_RULES } from '@/lib/standard/rules';
import { TopicCapture } from '@/components/features/TopicCapture';
import { FirstVisitGuide } from '@/components/features/FirstVisitGuide';
import { DailyCapture } from '@/components/features/DailyCapture';
import { ContinueWritingPanel } from '@/components/features/ContinueWritingPanel';
import { ReminderNudge } from '@/components/features/ReminderNudge';

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000';

const MODES = [
  {
    idx: '01',
    name: '提问',
    check: '按缺口出题，不问已经答过的。答得太短就追问细节。',
    href: '/studio/new',
    status: 'QUESTION ONLY',
  },
  {
    idx: '02',
    name: '质疑',
    check: '从你的原句反问：这一段只有结论没有因果，凭什么？',
    href: '/standards',
    status: 'EVIDENCE REQUIRED',
  },
  {
    idx: '03',
    name: '量门禁',
    check: '字数、小节、因果词、失效条件、AI 腔，逐项实测并给阈值。',
    href: '/standards#gates',
    status: 'PASS / FAIL',
  },
  {
    idx: '04',
    name: '审校',
    check: '按你启用的规则逐条判定，通过必须指到具体句子；依据不足就判未过。',
    href: '/standards',
    status: 'IN AUDIT',
    wait: true,
  },
];

const STEPS = [
  { n: '01', name: '立项', text: '定命题、读者、承诺与框架名。框架选错，后面每一章都会歪。' },
  { n: '02', name: '访谈', text: '你的回答原话入库，不改写、不润色、不扩写。' },
  { n: '03', name: '章纲', text: '每章一句 30–60 字的结论，再写清「删掉这章会缺什么」。' },
  { n: '04', name: '成稿', text: '你在稿纸上写；右边实时量字数、因果链、失效条件、AI 腔。' },
  { n: '05', name: '审校', text: '逐条判定，通过要给证据；没过就照写进报告，不替你遮。' },
];

const NOT_DOING = [
  { title: '不生成正文', text: '没有「一键成章」。任何能被直接粘进书稿的话，都不会由这个工具给出。' },
  { title: '不打分', text: '不报一个总分。只报启用的规则里哪几条没过、差在哪一句。' },
  { title: '不替你判断', text: '它问「你凭什么知道」，答案只能是你自己的经历、数据或判断。' },
];

export default function HomePage() {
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
            {MODES.map((mode) => (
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
      <ReminderNudge />

      <section className="inst-section" aria-labelledby="daily-title">
        <div className="inst-section-head">
          <span className="inst-k">SECTION 00 / EVERY DAY</span>
          <h2 id="daily-title">今天，留下一笔。</h2>
          <p>一个想法、一件经历、一个问题，都可以。一句话也算一次完整的成功。</p>
        </div>
        <DailyCapture compact />
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
          <Link className="inst-btn" href="/journal">看看我的记录 →</Link>
          <Link className="inst-btn inst-btn-ghost" href="/journal/weekly">生成每周回顾 →</Link>
        </div>
      </section>

      <section className="inst-section" aria-labelledby="carry-title">
        <div className="inst-section-head">
          <span className="inst-k">SECTION 00B / KEEP WRITING</span>
          <h2 id="carry-title">接着上次写。</h2>
          <p>只挑一篇最值得继续的稿子，给一个小动作。不想做，忽略就好。</p>
        </div>
        <ContinueWritingPanel />
      </section>

      <section className="inst-section" aria-labelledby="topics-title">
        <div className="inst-section-head">
          <span className="inst-k">SECTION 01B / FROM AN IDEA</span>
          <h2 id="topics-title">先有想法，再有稿子。</h2>
          <p>不用一开始就想好写什么。记一句，后面再慢慢打磨；也可以让 AI 从你已有的想法里发现选题。</p>
        </div>
        <TopicCapture compact />
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
          <Link className="inst-btn" href="/topics">打开选题库 →</Link>
          <Link className="inst-btn inst-btn-ghost" href="/studio/new">我已有明确任务，直接创作 →</Link>
        </div>
      </section>

      <section className="inst-section" aria-labelledby="steps-title">
        <div className="inst-section-head">
          <span className="inst-k">SECTION 02 / WORKFLOW</span>
          <h2 id="steps-title">一次只做一件事。</h2>
          <p>五步走完，你手里会有一本自己写的稿子和一份不替你说好话的审校报告。</p>
        </div>
        <div className="inst-constitution">
          {STEPS.map((step) => (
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
        <div className="inst-gate-panel">
          <div className="inst-gate-count">
            <strong>{String(EDITORIAL_RULES.length).padStart(2, '0')}</strong>
            <span className="inst-k">PRESET RULES</span>
            <p>预置起点，可增删启停。通过要给证据。</p>
          </div>
          <div className="inst-gates">
            {EDITORIAL_RULES.map((rule, i) => (
              <div className="inst-gate" key={rule.id}>
                <span className="inst-row-idx">{String(i + 1).padStart(2, '0')}</span>
                <span className="inst-gate-label">{rule.name}</span>
                <span className="inst-gate-threshold">{rule.check}</span>
              </div>
            ))}
          </div>
        </div>
        <p className="inst-caption">
          <Link href="/standards">预置规则的判据与教练提问 →</Link>
        </p>
      </section>

      <section className="inst-section" aria-labelledby="dont-title">
        <div className="inst-section-head">
          <span className="inst-k">SECTION 04 / EXCLUSIONS</span>
          <h2 id="dont-title">不做的三件事。</h2>
        </div>
        <div className="inst-constitution">
          {NOT_DOING.map((item, i) => (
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
