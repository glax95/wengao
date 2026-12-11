'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

/**
 * UX-2 项目内五阶段导航（Q16 全部收敛）。
 * 替代原 10 项平级 StageTabs：构思 → 结构 → 写作 → 审校 → 交付。
 * 辅助工具收进「更多工具」二级入口，不再与核心阶段平级争夺注意力。
 * 只改入口不改路由：旧 StageTabs 与各页面路由全部保留。
 */
type Stage = { key: string; label: string; href: string; hint?: string };

export function StageNav({
  projectId,
  chapterCount,
  firstChapterId,
}: {
  projectId: string;
  chapterCount: number;
  firstChapterId?: string | undefined;
}) {
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);
  const base = `/studio/${projectId}`;

  const stages: Stage[] = [
    { key: 'workbench', label: '构思', href: `${base}/workbench`, hint: '说出想法' },
    { key: 'outline', label: '结构', href: `${base}/outline`, hint: '搭起框架' },
    {
      key: 'chapter',
      label: '写作',
      href: firstChapterId ? `${base}/chapter/${firstChapterId}` : `${base}/outline`,
      hint: chapterCount > 0 ? `${chapterCount} 章` : '先建结构',
    },
    { key: 'audit', label: '审校', href: `${base}/audit`, hint: '查问题' },
    { key: 'export', label: '交付', href: `${base}/export`, hint: '导出' },
  ];

  const moreTools: { label: string; href: string }[] = [
    { label: '立项', href: `${base}/setup` },
    { label: '访谈', href: `${base}/interview` },
    { label: '知识库', href: `${base}/knowledge` },
    { label: '规则', href: `${base}/rules` },
    { label: '写作 DNA', href: `${base}/dna` },
    { label: '增长', href: `${base}/growth` },
    { label: '消融实验', href: `${base}/ablation` },
    { label: '概览', href: base },
  ];

  function isActive(href: string): boolean {
    if (href === base) return pathname === base;
    return pathname === href || pathname.startsWith(`${href}/`);
  }

  const current = stages.find((s) => isActive(s.href)) ?? stages[0];
  const moreActive = !stages.some((s) => isActive(s.href)) && moreTools.some((t) => isActive(t.href));

  return (
    <nav className="stage-nav" aria-label="写作阶段">
      <div className="stage-nav-main">
        {stages.map((stage, i) => (
          <Link
            key={stage.key}
            href={stage.href}
            className="stage-item"
            data-active={isActive(stage.href)}
            aria-current={isActive(stage.href) ? 'step' : undefined}
          >
            <span className="stage-num">{String(i + 1).padStart(2, '0')}</span>
            <span className="stage-name">{stage.label}</span>
            {stage.hint ? <span className="stage-hint">{stage.hint}</span> : null}
          </Link>
        ))}
      </div>
      <div className="stage-nav-more">
        <button
          type="button"
          className="btn btn-quiet"
          onClick={() => setMoreOpen((v) => !v)}
          aria-expanded={moreOpen}
          data-active={moreActive}
        >
          更多工具 {moreOpen ? '▴' : '▾'}
        </button>
        {moreOpen && (
          <div className="stage-more-list">
            {moreTools.map((tool) => (
              <Link
                key={tool.href}
                href={tool.href}
                className="btn btn-quiet"
                data-active={isActive(tool.href)}
              >
                {tool.label}
              </Link>
            ))}
          </div>
        )}
      </div>
      <span className="stage-current" aria-live="polite">当前：{current?.label ?? '构思'}</span>
    </nav>
  );
}
