'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

/**
 * P12.5 第一层帮助：首次访问三选一。状态存 localStorage，只记「已看过」，不是权限条件。
 * 可跳过、可从帮助中心重开、不在每次登录重复弹。
 */
const KEY = 'wengao-p12-onboarding-v1';

export function FirstVisitGuide() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    try {
      if (!window.localStorage.getItem(KEY)) setVisible(true);
    } catch { /* 隐私模式下不可用则不打扰 */ }
  }, []);

  function close(markDone: boolean) {
    if (markDone) {
      try { window.localStorage.setItem(KEY, 'done'); } catch { /* 忽略存储失败 */ }
    }
    setVisible(false);
  }

  if (!visible) return null;
  return (
    <section className="card" style={{ padding: 20, borderLeft: '3px solid var(--inst-coral)' }} aria-labelledby="first-guide-title">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start' }}>
        <div>
          <p className="eyebrow">START / 你想从哪里开始</p>
          <h2 id="first-guide-title" style={{ fontSize: 20, marginTop: 8 }}>先说一句话，或者直接从任务开始。</h2>
          <p className="small muted" style={{ marginTop: 8 }}>这个提示可以跳过，以后随时能从帮助中心重新打开。</p>
        </div>
        <button type="button" className="btn btn-quiet" onClick={() => close(false)} aria-label="跳过引导">跳过</button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 10, marginTop: 16 }}>
        <Link className="btn btn-primary" href="/topics" onClick={() => close(true)}>我有一个想法 →</Link>
        <Link className="btn btn-ghost" href="/topics#discover" onClick={() => close(true)}>帮我发现选题 →</Link>
        <Link className="btn btn-quiet" href="/studio/new" onClick={() => close(true)}>我已有明确任务 →</Link>
      </div>
    </section>
  );
}
