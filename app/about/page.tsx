import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: '为什么不代写',
  description:
    '代写能给你一份稿子，拿不走的是判断。问稿把「写」留给你，只承担提问、质疑、量门禁与审校。',
};

const GUARANTEES = [
  {
    idx: '01',
    title: '数据结构里没有「正文」字段',
    text: '教练返回的只有问题、判定和下一步。想代写也没有地方放，不靠提示词自律。',
  },
  {
    idx: '02',
    title: '门禁与审校是规则引擎',
    text: '数汉字、找因果词、扫 AI 腔、逐条判 false——全是可复现的规则，不调用生成模型。',
  },
  {
    idx: '03',
    title: '访谈只存你的原话',
    text: '你写什么就存什么，不改写、不润色、不扩写。素材卡是给你回看用的，不是给机器改写的。',
  },
  {
    idx: '04',
    title: '审校不给面子',
    text: '依据不足判未过，缺项补成未通过。一份全过又拿不出证据的审校，等于没审。',
  },
];

export default function AboutPage() {
  return (
    <main className="instrument-page">
      <div className="inst-topbar">
        <span className="inst-topbar-id">WENGAO / POSITION</span>
        <span className="inst-topbar-status">
          <i className="inst-dot" aria-hidden="true" />
          NO GHOSTWRITING · NO TOTAL SCORE
        </span>
      </div>

      <section className="inst-screen" aria-labelledby="about-title">
        <aside className="inst-rail">
          <span className="inst-k">THE ONE JOB</span>
          <strong className="inst-num">
            01<small>/问</small>
          </strong>
          <p className="inst-rail-note">
            你答
            <br />
            你写
            <br />
            你判断
          </p>
          <div className="inst-meter" aria-hidden="true">
            <i />
          </div>
          <span className="inst-k">AUTHOR OWNS THE TEXT</span>
        </aside>

        <div className="inst-main">
          <div className="inst-head">
            <h1 id="about-title">
              代写能给你一份稿子。<em>拿不走的是判断。</em>
            </h1>
            <span className="inst-k">WHY / NOT / HOW</span>
          </div>

          <div className="inst-rows">
            <div className="inst-row">
              <span className="inst-row-idx">01</span>
              <span className="inst-row-name">判断</span>
              <span className="inst-row-check">
                一本方法论的重量不在句子，在认为什么在起作用、凭什么、什么时候不成立。
              </span>
              <span className="inst-row-flag">
                <span className="inst-flag-value">
                  <i aria-hidden="true" />
                  AUTHOR ONLY
                </span>
              </span>
            </div>
            <div className="inst-row">
              <span className="inst-row-idx">02</span>
              <span className="inst-row-name">句子</span>
              <span className="inst-row-check">
                别人替你写，句子可以很顺，判断却是空的。所以这里没有「一键成章」，点下去只会给下一个问题。
              </span>
              <span className="inst-row-flag bad">
                <span className="inst-flag-value">
                  <i aria-hidden="true" />
                  NOT OFFERED
                </span>
              </span>
            </div>
          </div>

          <div className="inst-foot">
            <Link href="/studio/new" className="inst-btn">
              开始立项<span aria-hidden="true">→</span>
            </Link>
            <p className="inst-footnote">
              想批量产书的人会觉得它碍事。这正好。
            </p>
          </div>
        </div>
      </section>

      <p className="inst-caption">WENGAO://POSITION — THE TEXT STAYS YOURS</p>

      <section className="inst-section" aria-labelledby="guarantee-title">
        <div className="inst-section-head">
          <span className="inst-k">SECTION 02 / GUARANTEES</span>
          <h2 id="guarantee-title">技术上它做不到代写。</h2>
          <p>不是靠模型自觉，是靠数据结构和规则引擎把这条路堵住。</p>
        </div>
        <div className="inst-constitution">
          {GUARANTEES.map((item) => (
            <div className="inst-rule-line" key={item.idx}>
              <span className="inst-row-idx">{item.idx}</span>
              <span>
                <strong>{item.title}</strong> · {item.text}
              </span>
            </div>
          ))}
        </div>
      </section>

      <section className="inst-section" aria-labelledby="limit-title">
        <div className="inst-section-head">
          <span className="inst-k">SECTION 03 / LIMITS</span>
          <h2 id="limit-title">它也有做不到的事。</h2>
        </div>
        <div className="inst-constitution">
          <div className="inst-rule-line">
            <span className="inst-row-idx">×</span>
            <span>
              它不会让你写得更快，也不会替你想选题、找案例、判断一个说法站不站得住。
            </span>
          </div>
          <div className="inst-rule-line">
            <span className="inst-row-idx">+</span>
            <span>
              它只保证一件事：你写下来的每一句，都被同一套标准问过一遍。你会拿到一本自己写的稿子、一份逐条列出未过项的审校报告，以及下次还能用的流程。
            </span>
          </div>
        </div>
      </section>

      <section className="inst-end">
        <div>
          <span className="inst-k">READY TO WRITE</span>
          <h2>稿子还是你自己写。</h2>
        </div>
        <div className="inst-end-actions">
          <Link href="/studio/new" className="inst-btn">
            开始立项<span aria-hidden="true">→</span>
          </Link>
          <Link href="/standards" className="inst-btn inst-btn-ghost">
            看八条标准<span aria-hidden="true">↗</span>
          </Link>
        </div>
      </section>
    </main>
  );
}
