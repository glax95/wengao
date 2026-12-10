'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

/** 全站页头。新增入口只改这里；当前位置用等宽下划线标记，不用图标。 */
export function Header() {
  const pathname = usePathname();
  const active = (href: string) => (href === '/' ? pathname === '/' : pathname.startsWith(href));

  return (
    <header className="site-header">
      <div className="shell site-header-inner">
        <Link href="/" className="brand" aria-label="问稿首页">
          <span className="brand-mark" aria-hidden="true">
            问
          </span>
          问稿
        </Link>
        <span className="brand-sub">WENGAO / COACH</span>
        <nav className="nav" aria-label="主导航">
          <Link href="/standards" className="nav-hide" data-active={active('/standards')}>
            01 预置规则
          </Link>
          <Link href="/about" className="nav-hide" data-active={active('/about')}>
            02 它怎么想
          </Link>
          <Link href="/settings" className="nav-hide" data-active={active('/settings')}>
            03 设置
          </Link>
          <Link href="/studio" className="nav-cta" data-active={active('/studio')}>
            我的稿子
          </Link>
        </nav>
      </div>
    </header>
  );
}
