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
        <span className="brand-sub">写作工作台</span>
        <nav className="nav" aria-label="主导航">
          <Link href="/journal" className="nav-hide" data-active={active('/journal')}>
            我的记录
          </Link>
          <Link href="/retrospective" className="nav-hide" data-active={active('/retrospective')}>
            思想复盘
          </Link>
          <Link href="/topic-radar" className="nav-hide" data-active={active('/topic-radar')}>
            AI 选题库
          </Link>
          <Link href="/topics" className="nav-hide" data-active={active('/topics')}>
            选题库
          </Link>
          <Link href="/standards" className="nav-hide" data-active={active('/standards')}>
            写作标准
          </Link>
          <Link href="/help" className="nav-hide" data-active={active('/help')}>
            帮助与指南
          </Link>
          <Link href="/about" className="nav-hide" data-active={active('/about')}>
            关于问稿
          </Link>
          <Link href="/settings" className="nav-hide" data-active={active('/settings')}>
            设置
          </Link>
          <Link href="/studio" className="nav-cta" data-active={active('/studio')}>
            我的稿子
          </Link>
        </nav>
      </div>
    </header>
  );
}
