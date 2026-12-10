'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const TABS = [
  { key: '', label: '概览' },
  { key: '/setup', label: '立项' },
  { key: '/interview', label: '访谈' },
  { key: '/outline', label: '章纲' },
  { key: '/knowledge', label: '知识库' },
  { key: '/rules', label: '规则' },
  { key: '/audit', label: '审校' },
  { key: '/export', label: '交付' },
  { key: '/growth', label: '增长' },
  { key: '/dna', label: 'DNA' },
];

/** 一本书内部的阶段导航。章节编辑页不在标签里，从章纲或概览进。 */
export function StageTabs({ projectId }: { projectId: string }) {
  const pathname = usePathname();
  const base = `/studio/${projectId}`;

  return (
    <nav className="steps" aria-label="写作阶段">
      {TABS.map((tab, index) => {
        const href = `${base}${tab.key}`;
        const inChapter = pathname.startsWith(`${base}/chapter/`);
        const active = tab.key === ''
          ? pathname === base
          : tab.key === '/outline'
            ? pathname.startsWith(href) || inChapter
            : pathname.startsWith(href);
        return (
          <Link key={tab.key} href={href} className="step" data-active={active}>
            <span className="step-num">{String(index + 1).padStart(2, '0')}</span>
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
