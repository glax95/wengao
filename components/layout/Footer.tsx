import Link from 'next/link';

/** 全站页脚：把「不代写」这条承诺固定在最底下，每个页面都能看到。 */
export function Footer() {
  return (
    <footer className="site-footer">
      <div className="shell footer-inner">
        <span>问稿 · 按知一出版硬标准工作，不生成正文</span>
        <span style={{ display: 'flex', gap: 18 }}>
          <Link href="/standards">八条标准</Link>
          <Link href="/about">为什么不代写</Link>
          <span className="mono">v0.1</span>
        </span>
      </div>
    </footer>
  );
}
