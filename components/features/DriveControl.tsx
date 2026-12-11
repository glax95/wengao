'use client';

import { useState, useTransition } from 'react';
import { DRIVE_LEVELS, DRIVE_LEVEL_LABELS, type DriveLevel } from '@/lib/agent/types';
import { setDriveLevelAction } from '@/app/studio/[id]/workbench/actions';

/**
 * 协作模式控件（UX-2）。底层仍是 L0–L4 驾驶等级，但前台不把数字当主标签：
 * 用户看到可懂的模式名 + 「AI 能做什么/不会做什么」一句话（规范 §8），L0–L4 降为小字标注。
 * 后端契约 setDriveLevelAction 不变，值仍是 L0–L4。
 */
const MODE_NAMES: Record<DriveLevel, string> = {
  L0: '仅辅助',
  L1: '思想教练',
  L2: '协作写作',
  L3: '主动创作',
  L4: '自动执行',
};

const MODE_PROMISE: Record<DriveLevel, string> = {
  L0: 'AI 只提供工具和检查，不主动推进、不改正文',
  L1: 'AI 主要靠追问帮你理清，正文仍由你写',
  L2: 'AI 给段落建议，采纳前不覆盖你的原稿',
  L3: 'AI 按确认的框架起草初稿，关键节点等你确认',
  L4: 'AI 连续推进，重要和高风险操作仍需你确认',
};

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
        <span className="inst-k">协作模式</span>
        <strong style={{ color: 'var(--ui-accent)' }}>{MODE_NAMES[current]}</strong>
        <span className="tiny muted">{MODE_PROMISE[current]}</span>
        <span className="tiny" style={{ fontFamily: 'var(--font-mono)', color: 'var(--ui-ink-faint)' }}>
          {current}
        </span>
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
            title={`${MODE_NAMES[lv]}：${DRIVE_LEVEL_LABELS[lv]}`}
          >
            {MODE_NAMES[lv]}
          </button>
        ))}
      </div>
      {message && (
        <p className="tiny" style={{ marginTop: 8, color: 'var(--ui-ink-muted)' }} aria-live="polite">
          {message}
        </p>
      )}
    </div>
  );
}
