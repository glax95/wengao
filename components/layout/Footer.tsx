import Link from 'next/link';

/** 全站页脚：状态行，把「不代写」这条承诺固定在最底下。 */
export function Footer() {
  return (
    <footer className="site-footer">
      <div className="shell footer-inner">
        <span>WENGAO / NO GHOSTWRITING · 只提问、质疑、量门禁、做审校</span>
        <span style={{ display: 'flex', gap: 18 }}>
          <Link href="/standards">预置规则</Link>
          <Link href="/about">为什么不代写</Link>
          <span className="mono">V0.1</span>
        </span>
      </div>
    </footer>
  );
}
