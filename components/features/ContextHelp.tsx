'use client';

import { useEffect, useState } from 'react';

/**
 * P12.5 第三层帮助：页面内短说明。首次自动展开、可关闭、可重复查看；
 * 已读状态只在浏览器本地，不作为权限条件，也不阻断核心操作。
 */
export function ContextHelp({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  const key = `wengao-help-${id}`;
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(true);

  useEffect(() => {
    try {
      const wasSeen = window.localStorage.getItem(key) === 'seen';
      setSeen(wasSeen);
      setOpen(!wasSeen);
    } catch { setOpen(true); }
  }, [key]);

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next) {
      setSeen(true);
      try { window.localStorage.setItem(key, 'seen'); } catch { /* 存储不可用不阻断 */ }
    }
  }

  return (
    <aside className="card card-tight" style={{ padding: 12, borderLeft: '2px solid var(--inst-line)' }}>
      <button type="button" className="btn btn-quiet" onClick={toggle} aria-expanded={open}>
        {open ? '收起说明' : '为什么这样做？'} · {title}{seen ? '' : ' · 新'}
      </button>
      {open && <div className="small muted" style={{ marginTop: 8, lineHeight: 1.7 }}>{children}</div>}
    </aside>
  );
}
