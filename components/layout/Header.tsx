import Link from 'next/link';

/** 全站页头。新增入口只改这里。 */
export function Header() {
  return (
    <header className="site-header">
      <div className="shell site-header-inner">
        <Link href="/" className="brand" aria-label="问稿首页">
          <span className="brand-mark" aria-hidden="true">
            问
          </span>
          问稿
        </Link>
        <span className="brand-sub">知一 · 写作教练</span>
        <nav className="nav" aria-label="主导航">
          <Link href="/standards" className="nav-hide">
            八条标准
          </Link>
          <Link href="/about" className="nav-hide">
            不做代写
          </Link>
          <Link href="/studio" className="nav-cta">
            我的稿子
          </Link>
        </nav>
      </div>
    </header>
  );
}
