import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: '它怎么想',
  description:
    '问稿是 AI 原生的思想写作工作台：六个 Agent 帮你把零散观点变成文章，驾驶权、判断权与签字权始终在你手里。',
};

const GUARANTEES = [
  {
    idx: '01',
    title: '无依据不落库',
    text: 'AI 草稿必须带 trace，指回你的原话、素材或启用的规则；空依据的段落直接剔除，不进稿子。',
  },
  {
    idx: '02',
    title: '不给总分',
    text: '只报哪几条没过、差在哪一句、依据落在哪里，不把写作压成一个可以比较的分数。',
  },
  {
    idx: '03',
    title: '核心规则作者签字',
    text: '8 条硬标准即便机械判定通过，也要你签字才算过；书中与自定义规则允许 AI 按证据自判，但你可一键推翻。',
  },
  {
    idx: '04',
    title: '四类来源分标签',
    text: '你的原话、知识库、外部资料、AI 生成分开标注，导出时也不混写，谁说的始终可查。',
  },
];

export default function AboutPage() {
  return (
    <main className="instrument-page">
      <div className="inst-topbar">
        <span className="inst-topbar-id">WENGAO / POSITION</span>
        <span className="inst-topbar-status">L0–L4 · AUTHOR IN THE LOOP</span>
      </div>

      <section className="inst-screen" aria-labelledby="about-title">
        <aside className="inst-rail">
          <span className="inst-k">THE ONE JOB</span>
          <strong className="inst-num">
            06<small>/角色</small>
          </strong>
          <p className="inst-rail-note">
            你说
            <br />
            它们做
            <br />
            你定稿
          </p>
          <div className="inst-meter" aria-hidden="true">
            <i />
          </div>
          <span className="inst-k">DRIVE LEVEL IS YOURS</span>
        </aside>

        <div className="inst-main">
          <div className="inst-head">
            <h1 id="about-title">
              把想法交给工作台。<em>把判断留给自己。</em>
            </h1>
            <span className="inst-k">THINK / DRAFT / SIGN</span>
          </div>

          <div className="inst-rows">
            <div className="inst-row">
              <span className="inst-row-idx">01</span>
              <span className="inst-row-name">群聊</span>
              <span className="inst-row-check">
                你像聊天一样说零散观点，主编是唯一对话对象，思想教练、研究员、结构编辑等角色在后台协作。
              </span>
              <span className="inst-row-flag">
                <span className="inst-flag-value">
                  <i aria-hidden="true" />
                  YOU TALK
                </span>
              </span>
            </div>
            <div className="inst-row">
              <span className="inst-row-idx">02</span>
              <span className="inst-row-name">驾驶</span>
              <span className="inst-row-check">
                L0 纯手写到 L4 高度自动，随时按章节调高低；降一级，AI 就少接管一点，上下文不丢。
              </span>
              <span className="inst-row-flag">
                <span className="inst-flag-value">
                  <i aria-hidden="true" />
                  YOU DRIVE
                </span>
              </span>
            </div>
          </div>

          <div className="inst-foot">
            <Link href="/studio/new" className="inst-btn">
              开始我的第一本<span aria-hidden="true">→</span>
            </Link>
            <p className="inst-footnote">稿子是你署名的，所以判断也必须是你签的。</p>
          </div>
        </div>
      </section>

      <p className="inst-caption">WENGAO://POSITION — THE JUDGMENT STAYS YOURS</p>

      <section className="inst-section" aria-labelledby="guarantee-title">
        <div className="inst-section-head">
          <span className="inst-k">SECTION 02 / GUARANTEES</span>
          <h2 id="guarantee-title">三条底线写进结构，不靠模型自觉。</h2>
          <p>放开 AI 起草之后，这些是让稿子仍然算「你的」的护栏。</p>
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
          <h2 id="limit-title">它也有不做的事。</h2>
        </div>
        <div className="inst-constitution">
          <div className="inst-rule-line">
            <span className="inst-row-idx">×</span>
            <span>不接平台发布 API、不做多用户协作、不重建笔记工具；知识源只登记连接与摘要。</span>
          </div>
          <div className="inst-rule-line">
            <span className="inst-row-idx">+</span>
            <span>它保证每条 AI 段落可溯源、每次判定可复核、每个驾驶档位都保留你的上下文与签字权。</span>
          </div>
        </div>
      </section>

      <section className="inst-end">
        <div>
          <span className="inst-k">READY TO WRITE</span>
          <h2>想法说出来，稿子你来定。</h2>
        </div>
        <div className="inst-end-actions">
          <Link href="/studio/new" className="inst-btn">
            开始我的第一本<span aria-hidden="true">→</span>
          </Link>
          <Link href="/standards" className="inst-btn inst-btn-ghost">
            看预置规则<span aria-hidden="true">↗</span>
          </Link>
        </div>
      </section>
    </main>
  );
}
