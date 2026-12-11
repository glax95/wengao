'use client';

import { useEffect, useRef, type RefObject } from 'react';

/**
 * UX-7.5 §9.5 抽屉可访问性：打开时把焦点移入抽屉、Tab 限制在抽屉内，
 * Escape 关闭并把焦点还给触发按钮，关闭时恢复页面滚动位置。
 *
 * 只处理 DOM 焦点/滚动，不含业务状态；传入 active（是否打开）、面板 ref、关闭回调。
 */
const FOCUSABLE = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function useDrawerFocus(
  active: boolean,
  panelRef: RefObject<HTMLElement | null>,
  onClose: () => void,
) {
  const triggerRef = useRef<HTMLElement | null>(null);
  const scrollY = useRef(0);

  useEffect(() => {
    if (!active) return;
    triggerRef.current = document.activeElement as HTMLElement | null;
    scrollY.current = window.scrollY;
    const panel = panelRef.current;
    const first = panel?.querySelector<HTMLElement>(FOCUSABLE) ?? panel;
    first?.focus();

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !panel) return;
      const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE))
        .filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (items.length === 0) return;
      const firstItem = items[0]!;
      const lastItem = items[items.length - 1]!;
      if (event.shiftKey && document.activeElement === firstItem) {
        event.preventDefault();
        lastItem.focus();
      } else if (!event.shiftKey && document.activeElement === lastItem) {
        event.preventDefault();
        firstItem.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      // 关闭后焦点回到触发按钮，滚动位置复原。
      triggerRef.current?.focus();
      window.scrollTo({ top: scrollY.current });
    };
  }, [active, panelRef, onClose]);
}
