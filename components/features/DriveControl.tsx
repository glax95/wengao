'use client';

import { useState, useTransition } from 'react';
import { DRIVE_LEVELS, DRIVE_LEVEL_LABELS, type DriveLevel } from '@/lib/agent/types';
import { setDriveLevelAction } from '@/app/studio/[id]/workbench/actions';

/**
 * L0–L4 驾驶控件（P0 雏形）。当前等级从 project_revisions 读，切换写回那里。
 * P1 会把它搬进主对话空间顶栏；这里先保证「可展示、可切换、不丢上下文」。
 */
export function DriveControl({
  projectId,
  level,
}: {
  projectId: string;
  level: DriveLevel;
}) {
  const [current, setCurrent] = useState<DriveLevel>(level);
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState('');

  function choose(next: DriveLevel) {
    if (next === current || pending) return;
    startTransition(async () => {
      const res = await setDriveLevelAction(projectId, next);
      setMessage(res.message);
      if (res.ok) setCurrent(next);
    });
  }

  return (
    <div className="inst-panel" style={{ marginTop: 12, padding: '12px 14px' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <span className="inst-k">DRIVE / 驾驶等级</span>
        <strong style={{ fontFamily: 'var(--font-mono)', color: 'var(--inst-green)' }}>{current}</strong>
        <span className="tiny muted">{DRIVE_LEVEL_LABELS[current]}</span>
      </div>
      <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
        {DRIVE_LEVELS.map((lv) => (
          <button
            key={lv}
            type="button"
            className="btn btn-quiet"
            data-active={lv === current}
            disabled={pending}
            onClick={() => choose(lv)}
            aria-pressed={lv === current}
            style={{ padding: '4px 12px', fontFamily: 'var(--font-mono)' }}
          >
            {lv}
          </button>
        ))}
      </div>
      {message && (
        <p className="tiny" style={{ marginTop: 8, color: 'var(--inst-dim)' }} aria-live="polite">
          {message}
        </p>
      )}
    </div>
  );
}
