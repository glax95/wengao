import Link from 'next/link';
import type { ReactNode } from 'react';

/**
 * UX-5 辅助工具统一页头（server 组件，无状态）。
 *
 * 知识库 / 规则 / DNA / 增长 / 消融五页共用同一套页头：
 * eyebrow（工具名）+ 标题 + 一句说明 + 可选徽标 + 返回工作台入口。
 * 只统一呈现，不改任何 action、仓储或路由。
 */
export function ToolPageHeader({
  eyebrow,
  title,
  description,
  badge,
  backTo,
  children,
}: {
  eyebrow: string;
  title: string;
  description: string;
  badge?: ReactNode;
  backTo: string;
  children?: ReactNode;
}) {
  return (
    <div className="tool-page-head">
      <div className="tool-page-head-main">
        <p className="eyebrow">{eyebrow}</p>
        <h1 className="display-sm tool-page-title">{title}</h1>
        <p className="hint tool-page-desc">{description}</p>
        {children}
      </div>
      <div className="tool-page-head-side">
        {badge}
        <Link className="btn btn-quiet" href={backTo}>← 返回工作台</Link>
      </div>
    </div>
  );
}
