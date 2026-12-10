import Link from 'next/link';

/** 全站页脚：状态行，把三条不变纪律固定在最底下。 */
export function Footer() {
  return (
    <footer className="site-footer">
      <div className="shell footer-inner">
        <span>WENGAO / AI NATIVE · 无依据不落库 · 不给总分 · 核心规则作者签字</span>
        <span style={{ display: 'flex', gap: 18 }}>
          <Link href="/standards">预置规则</Link>
          <Link href="/about">它怎么想</Link>
          <Link href="/settings">设置</Link>
          <span className="mono">V0.1</span>
        </span>
      </div>
    </footer>
  );
}
