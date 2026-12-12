'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { resolveStageState, type StageKey } from '@/lib/stage-nav';

/**
 * UX-2 项目内五阶段导航（Q16 全部收敛）+ UX-7.2 状态修复。
 * 阶段由「当前路由语义」决定（lib/stage-nav 纯函数），不看第一章 id 或导航目标：
 * 任意 /chapter/:id 都高亮写作；辅助页落到「更多工具」态，不回退构思；
 * 无章节时写作不与结构双选。只改入口不改路由。
 */
type Stage = { key: StageKey; label: string; href: string; hint?: string };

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
    { label: '内容作品', href: `${base}/outputs` },
    { label: '规则', href: `${base}/rules` },
    { label: '写作 DNA', href: `${base}/dna` },
    { label: '增长', href: `${base}/growth` },
    { label: '消融实验', href: `${base}/ablation` },
    { label: '概览', href: base },
  ];

  const { active, auxiliary } = resolveStageState({ pathname, projectId, chapterCount });
  const currentLabel = stages.find((s) => s.key === active)?.label ?? (auxiliary ? '更多工具' : '构思');
  const normalizedPath = pathname.split(/[?#]/, 1)[0]?.replace(/\/+$/, '') ?? '';
  const isCurrentTool = (href: string) => normalizedPath === href.replace(/\/+$/, '');

  return (
    <nav className="stage-nav" aria-label="写作阶段">
      <div className="stage-nav-main">
        {stages.map((stage, i) => {
          const isActive = stage.key === active;
          return (
            <Link
              key={stage.key}
              href={stage.href}
              className="stage-item"
              data-active={isActive}
              aria-current={isActive ? 'step' : undefined}
            >
              <span className="stage-num">{String(i + 1).padStart(2, '0')}</span>
              <span className="stage-name">{stage.label}</span>
              {stage.hint ? <span className="stage-hint">{stage.hint}</span> : null}
            </Link>
          );
        })}
      </div>
      <div className="stage-nav-more">
        <button
          type="button"
          className="btn btn-quiet"
          onClick={() => setMoreOpen((v) => !v)}
          aria-expanded={moreOpen}
          data-active={auxiliary}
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
                data-active={isCurrentTool(tool.href)}
              >
                {tool.label}
              </Link>
            ))}
          </div>
        )}
      </div>
      <span className="stage-current" aria-live="polite">当前：{currentLabel}</span>
    </nav>
  );
}
