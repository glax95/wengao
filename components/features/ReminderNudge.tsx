'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { z } from 'zod';
import { readJsonSafe, describeFailure } from '@/lib/http/read-json-safe';

const nudgeSchema = z.object({
  show: z.boolean(), text: z.string(), reason: z.string(),
  state: z.string().optional(), localDate: z.string().optional(),
});

/**
 * P13.6 / P13.8.9：只在作者授权后出现的一条温和应用内提示，可一键收起。
 *
 * 状态纪律：GET 只判断是否符合条件；组件**确实渲染出内容后**才发 action=shown 确认曝光，
 * 避免「接口返回了但页面没显示」被误记为已打扰。用户关闭时发 action=dismiss。
 */
export function ReminderNudge() {
  const [nudge, setNudge] = useState<z.infer<typeof nudgeSchema> | null>(null);
  const [notice, setNotice] = useState('');
  const confirmedRef = useRef(false);

  useEffect(() => {
    let alive = true;
    fetch('/api/reminders/nudge', { cache: 'no-store' })
      .then((res) => readJsonSafe<unknown>(res))
      .then((result) => {
        if (!alive) return;
        if (!result.ok) { setNotice(describeFailure(result)); return; }
        const parsed = nudgeSchema.safeParse(result.data);
        if (parsed.success && parsed.data.show) setNudge(parsed.data);
      })
      .catch(() => { if (alive) setNotice('轻提示暂时读不到，不影响记录。'); });
    return () => { alive = false; };
  }, []);

  // 渲染成功后确认曝光：只发一次，幂等接口可安全重试。
  useEffect(() => {
    if (!nudge || confirmedRef.current) return;
    confirmedRef.current = true;
    fetch('/api/reminders/nudge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'shown' }),
    }).catch(() => undefined);
  }, [nudge]);

  async function dismiss() {
    await fetch('/api/reminders/nudge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'dismiss' }),
    }).catch(() => undefined);
    setNudge(null);
  }

  if (notice) return <p className="small muted">{notice}</p>;
  if (!nudge) return null;
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <p style={{ margin: 0 }}>{nudge.text}</p>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 8 }}>
        <Link className="btn btn-primary" href="/journal">留下一笔 →</Link>
        <Link className="btn btn-ghost" href="/tasks">继续写作 →</Link>
        <button type="button" className="btn btn-quiet" onClick={dismiss}>知道了</button>
      </div>
    </div>
  );
}
