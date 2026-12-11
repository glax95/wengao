'use client';

import { MOBILE_VIEWS, MOBILE_VIEW_LABELS, type MobileView } from '@/lib/mobile-view';

/**
 * UX-6 移动端三主视图切换（仅移动端显示，桌面靠 CSS 隐藏）。
 * 用 tablist 语义与 aria-selected 暴露当前视图，键盘可聚焦切换。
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
  return (
    <div className="mobile-view-tabs" role="tablist" aria-label="移动端主视图">
      {MOBILE_VIEWS.map((key) => {
        const meta = MOBILE_VIEW_LABELS[key];
        return (
          <button
            key={key}
            type="button"
            role="tab"
            className="mobile-view-tab"
            data-active={view === key}
            aria-selected={view === key}
            aria-controls={`mobile-panel-${key}`}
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
