'use client';

import { useRef } from 'react';
import { MOBILE_VIEWS, MOBILE_VIEW_LABELS, type MobileView } from '@/lib/mobile-view';

/**
 * UX-6 移动端三主视图切换（仅移动端显示，桌面靠 CSS 隐藏）。
 * UX-7.5 §9.5：补齐完整 Tab 键盘交互——roving tabindex、方向键/Home/End 切换、
 * 与对应 tabpanel（WorkbenchShell 中 role=tabpanel）通过 id/aria-labelledby 关联。
 */
export function MobileViewTabs({
  view,
  onChange,
  ideasCount,
}: {
  view: MobileView;
  onChange: (view: MobileView) => void;
  ideasCount?: number;
}) {
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const current = MOBILE_VIEWS.indexOf(view);
    let next = current;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (current + 1) % MOBILE_VIEWS.length;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (current - 1 + MOBILE_VIEWS.length) % MOBILE_VIEWS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = MOBILE_VIEWS.length - 1;
    else return;
    event.preventDefault();
    const target = MOBILE_VIEWS[next]!;
    onChange(target);
    tabRefs.current[target]?.focus();
  }

  return (
    <div
      className="mobile-view-tabs"
      role="tablist"
      aria-label="移动端主视图"
      onKeyDown={onKeyDown}
    >
      {MOBILE_VIEWS.map((key) => {
        const meta = MOBILE_VIEW_LABELS[key];
        const selected = view === key;
        return (
          <button
            key={key}
            ref={(el) => { tabRefs.current[key] = el; }}
            type="button"
            role="tab"
            id={`mobile-tab-${key}`}
            className="mobile-view-tab"
            data-active={selected}
            aria-selected={selected}
            aria-controls={`mobile-panel-${key}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(key)}
          >
            <span className="mobile-view-tab-label">{meta.label}</span>
            <span className="mobile-view-tab-hint">
              {key === 'ideas' && ideasCount ? `${meta.hint} ${ideasCount}` : meta.hint}
            </span>
          </button>
        );
      })}
    </div>
  );
}
