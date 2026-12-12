'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { z } from 'zod';
import { readJsonSafe, describeFailure } from '@/lib/http/read-json-safe';

const nudgeSchema = z.object({
  show: z.boolean(), text: z.string(), reason: z.string(),
});

/** P13.6：只在作者授权后出现的一条温和应用内提示，可一键收起。 */
export function ReminderNudge() {
  const [nudge, setNudge] = useState<z.infer<typeof nudgeSchema> | null>(null);
  const [notice, setNotice] = useState('');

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

  async function dismiss() {
    await fetch('/api/reminders/nudge', { method: 'POST' }).catch(() => undefined);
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
