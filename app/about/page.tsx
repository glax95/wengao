import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: '为什么不代写',
  description:
    '代写能给你一份稿子，拿不走的是判断。问稿把「写」留给你，只承担提问、质疑、量门禁与审校。',
};

export default function AboutPage() {
  return (
    <main className="shell-narrow" style={{ padding: '56px 28px 80px' }}>
      <p className="eyebrow">立场</p>
      <h1 className="display-sm" style={{ marginTop: 12 }}>
        代写能给你一份稿子，拿不走的是判断。
      </h1>

      <div className="lede" style={{ marginTop: 20, display: 'grid', gap: 16 }}>
        <p>
          一本方法论的重量不在句子，在判断：你认为什么在起作用、凭什么这么认为、什么时候会不成立。这三件事只能从你自己的经验里长出来。别人替你写，句子可以很顺，判断却是空的。
        </p>
        <p>所以这个工具没有「一键成章」。你点下去，它只会给你下一个问题。</p>
      </div>

      <hr className="hr" style={{ margin: '36px 0' }} />

      <h2 className="serif" style={{ fontSize: 20, marginBottom: 14 }}>
        技术上它做不到代写
      </h2>
      <div className="list">
        {[
          [
            '数据结构里没有「正文」字段',
            '教练返回的只有问题、判定和下一步。想代写也没有地方放，不靠提示词自律。',
          ],
          [
            '门禁与审校是规则引擎',
            '数汉字、找因果词、扫 AI 腔、逐条判 false——全是可复现的规则，不调用生成模型。',
          ],
          [
            '访谈只存你的原话',
            '你写什么就存什么，不改写、不润色、不扩写。素材卡是给你回看用的，不是给机器改写的。',
          ],
          [
            '审校不给面子',
            '依据不足判未过，缺项补成未通过。一份全过又拿不出证据的审校，等于没审。',
          ],
        ].map(([title, text]) => (
          <div className="list-row" key={title} style={{ alignItems: 'flex-start' }}>
            <span className="serif" style={{ fontSize: 15.5, minWidth: 210 }}>
              {title}
            </span>
            <span className="small" style={{ color: 'var(--ink-2)', lineHeight: 1.8 }}>
              {text}
            </span>
          </div>
        ))}
      </div>

      <h2 className="serif" style={{ fontSize: 20, margin: '40px 0 14px' }}>
        它也有做不到的事
      </h2>
      <p className="small" style={{ color: 'var(--ink-2)', lineHeight: 1.9 }}>
        它不会让你写得更快。它也不会替你想选题、替你找案例、替你判断一个说法站不站得住。它只保证一件事：你写下来的每一句，都被同一套标准问过一遍。想批量产书的人会觉得它碍事，这正好。
      </p>

      <h2 className="serif" style={{ fontSize: 20, margin: '40px 0 14px' }}>
        你会拿到什么
      </h2>
      <p className="small" style={{ color: 'var(--ink-2)', lineHeight: 1.9 }}>
        一本你自己写的稿子，一份逐条列出未过项的审校报告，以及一套下次还能用的流程：先定命题与框架，再用访谈把经验问出来，然后一章一个主张地写，最后交给一次不替你说好话的审校。
      </p>

      <div style={{ marginTop: 40, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <Link className="btn btn-primary" href="/studio/new">
          开始立项
        </Link>
        <Link className="btn btn-ghost" href="/standards">
          看八条标准
        </Link>
      </div>
    </main>
  );
}
