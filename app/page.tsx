import Link from 'next/link';
import { EDITORIAL_RULES } from '@/lib/standard/rules';

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000';

const STEPS = [
  {
    n: '01',
    name: '立项',
    text: '先定命题、读者、承诺与框架名。框架选错，后面每一章都会歪。',
  },
  {
    n: '02',
    name: '访谈',
    text: '教练按缺口提问：具体场景、机制、证据、边界。你的回答原话入库，不改写。',
  },
  {
    n: '03',
    name: '章纲',
    text: '每章一句 30–60 字的结论，再写清「删掉这章会缺什么」。写不出缺口就删。',
  },
  {
    n: '04',
    name: '成稿',
    text: '你在稿纸上写。右边实时量：字数、因果链、失效条件、AI 腔，一条都不放过。',
  },
  {
    n: '05',
    name: '审校',
    text: '八条逐条判定，通过要给证据。没过就照写进报告，不替你遮。',
  },
];

const NOT_DOING = [
  {
    title: '不生成正文',
    text: '没有「一键成章」按钮。任何一段能被直接粘进书稿的话，都不会由这个工具给出。',
  },
  {
    title: '不打分',
    text: '不报「质量 92 分」。只报八条里哪几条没过、差在哪一句。',
  },
  {
    title: '不替你判断',
    text: '它问「你凭什么知道」，答案只能是你自己的经历、数据或判断。',
  },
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
    <main>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />

      <section className="hero">
        <div className="shell hero-grid">
          <div className="rise">
            <p className="eyebrow">知一 · 写作教练</p>
            <h1 className="display" style={{ marginTop: 14 }}>
              不代写一个字。
              <br />
              只把你自己问清楚。
            </h1>
            <p className="lede" style={{ marginTop: 20 }}>
              写不下去，通常不是文笔问题，是还没想清楚：这一章到底主张什么、凭什么、什么时候不成立。问稿不替你写，它按出版硬标准一遍遍问，直到你能自己答上来。
            </p>
            <div className="hero-actions">
              <Link className="btn btn-primary btn-lg" href="/studio/new">
                开始我的第一本
              </Link>
              <Link className="btn btn-ghost btn-lg" href="/standards">
                看那八条标准
              </Link>
            </div>
            <p className="hero-note" style={{ marginTop: 16 }}>
              没有 AI 润色，没有续写，没有代笔。稿子里不会出现一个不是你写的句子。
            </p>
          </div>

          <div className="specimen rise rise-2" aria-label="稿纸与朱批示意">
            <div className="specimen-head">
              <span className="tiny muted">第 3 章 · 把访谈变成论证</span>
              <span className="badge badge-fail">3 项待修</span>
            </div>
            <p className="specimen-body">
              我做咨询的第三年，见过一个团队把复盘会开成了追责会。三个月后同一批人又在同一个地方跌倒。
              <mark>这说明复盘机制的效果非常显著。</mark>
            </p>
            <div className="margin-note">
              <strong>朱批 · 证据</strong>
              <br />
              「效果非常显著」——这一段没有一个具体数字。三个月里到底改了什么？从几次降到几次？如果拿不出，就删掉这句判断。
            </div>
            <div className="margin-note" style={{ borderLeftColor: 'var(--ink-3)' }}>
              <strong>门禁</strong>
              <br />
              正文字数 412 / 1100 · 因果链 1 处 · 失效条件 0 处 · AI 腔 1 处
            </div>
          </div>
        </div>
      </section>

      <section className="shell" style={{ padding: '64px 28px 8px' }}>
        <p className="eyebrow">它做什么</p>
        <h2 className="display-sm" style={{ marginTop: 10, marginBottom: 28 }}>
          四件事，都指向同一个目的：让你自己写出来。
        </h2>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
            gap: 16,
          }}
        >
          {[
            ['提问', '按缺口出题，不问已经答过的。答得太短会被追问：给一个人名、一个时间，或一个数字。'],
            ['质疑', '从你的稿子里摘出原句反问：这一段只有结论没有因果，凭什么？'],
            ['量门禁', '字数、小节、因果词、失效条件、误区、AI 腔，八类机械红线实时算给你看。'],
            ['审校', '八条逐条判定，pass 必须指到具体句子。依据不足就判未过。'],
          ].map(([title, text]) => (
            <div className="card" key={title}>
              <h3 className="serif" style={{ fontSize: 18, marginBottom: 8 }}>
                {title}
              </h3>
              <p className="small" style={{ color: 'var(--ink-2)', lineHeight: 1.8 }}>
                {text}
              </p>
            </div>
          ))}
        </div>
      </section>

      <section className="shell" style={{ padding: '56px 28px 8px' }}>
        <p className="eyebrow">五个阶段</p>
        <h2 className="display-sm" style={{ marginTop: 10, marginBottom: 24 }}>
          一次只做一件事。
        </h2>
        <div className="list">
          {STEPS.map((step) => (
            <div className="list-row" key={step.n}>
              <span className="mono tiny muted" style={{ minWidth: 28 }}>
                {step.n}
              </span>
              <span className="serif" style={{ fontSize: 16, minWidth: 56 }}>
                {step.name}
              </span>
              <span className="small" style={{ color: 'var(--ink-2)', lineHeight: 1.75 }}>
                {step.text}
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="shell" style={{ padding: '56px 28px 8px' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
          <div>
            <p className="eyebrow">出版硬标准</p>
            <h2 className="display-sm" style={{ marginTop: 10 }}>
              八条，逐条能判 false。
            </h2>
          </div>
          <Link className="btn btn-ghost" href="/standards">
            看每一条怎么验
          </Link>
        </div>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
            gap: 1,
            background: 'var(--rule)',
            border: '1px solid var(--rule)',
            borderRadius: 8,
            overflow: 'hidden',
            marginTop: 22,
          }}
        >
          {EDITORIAL_RULES.map((rule, i) => (
            <div key={rule.id} style={{ background: 'var(--paper-raised)', padding: '18px 20px' }}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'baseline' }}>
                <span className="mono tiny muted">{String(i + 1).padStart(2, '0')}</span>
                <h3 className="serif" style={{ fontSize: 15.5 }}>
                  {rule.name}
                </h3>
              </div>
              <p className="small" style={{ color: 'var(--ink-3)', marginTop: 6, lineHeight: 1.7 }}>
                {rule.plain}
              </p>
            </div>
          ))}
        </div>
      </section>

      <section className="shell" style={{ padding: '56px 28px 8px' }}>
        <p className="eyebrow">我们不做的三件事</p>
        <div className="card" style={{ marginTop: 18, padding: '8px 24px' }}>
          {NOT_DOING.map((item) => (
            <div className="list-row" key={item.title} style={{ alignItems: 'flex-start' }}>
              <span
                className="serif"
                style={{ fontSize: 17, color: 'var(--vermilion)', minWidth: 96 }}
              >
                {item.title}
              </span>
              <span className="small" style={{ color: 'var(--ink-2)', lineHeight: 1.8 }}>
                {item.text}
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="shell" style={{ padding: '56px 28px 80px' }}>
        <div
          className="card"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 20,
            alignItems: 'center',
            justifyContent: 'space-between',
            background: 'var(--paper-raised)',
          }}
        >
          <div>
            <h2 className="display-sm">你已经有那本书了，只是还没问出来。</h2>
            <p className="small muted" style={{ marginTop: 8 }}>
              从一个命题开始，第一轮访谈大概二十分钟。
            </p>
          </div>
          <Link className="btn btn-vermilion btn-lg" href="/studio/new">
            开始立项
          </Link>
        </div>
      </section>
    </main>
  );
}
