'use client';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { readJsonSafe, describeFailure } from '@/lib/http/read-json-safe';

const settingsSchema = z.object({
  enabled: z.boolean(), time: z.string(), timezone: z.string(),
  pausedUntil: z.string().nullable(), channel: z.string(),
});
type Settings = z.infer<typeof settingsSchema>;
const responseSchema = z.object({ settings: settingsSchema });

/** P13.6：默认关闭；必须显式授权应用内渠道，可随时一键关闭或暂停。 */
export function ReminderSettingsPanel() {
  const [draft, setDraft] = useState<Settings>({
    enabled: false, time: '20:00', timezone: 'Asia/Shanghai', pausedUntil: null, channel: '',
  });
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch('/api/reminders/settings', { cache: 'no-store' })
      .then((res) => readJsonSafe<unknown>(res))
      .then((result) => {
        if (!alive) return;
        if (!result.ok) { setNotice(describeFailure(result)); return; }
        const parsed = responseSchema.safeParse(result.data);
        if (parsed.success) setDraft(parsed.data.settings);
      })
      .catch(() => { if (alive) setNotice('暂时读不到提醒设置。'); });
    return () => { alive = false; };
  }, []);

  async function send(body: Record<string, unknown>) {
    setBusy(true);
    setNotice('');
    try {
      const res = await fetch('/api/reminders/settings', {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const result = await readJsonSafe<unknown>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      const parsed = responseSchema.safeParse(result.data);
      if (parsed.success) setDraft(parsed.data.settings);
      else setNotice('保存结果格式不正确。');
    } catch {
      setNotice('保存失败，设置未改变。');
    } finally {
      setBusy(false);
    }
  }

  const paused = Boolean(draft.pausedUntil && Date.parse(draft.pausedUntil) > Date.now());
  const canSave = !draft.enabled || draft.channel === 'in_app';

  return (
    <section className="inst-section" id="reminders" aria-labelledby="reminder-settings-title">
      <div className="inst-section-head">
        <span className="inst-k">P13 / GENTLE REMINDERS</span>
        <h2 id="reminder-settings-title">应用内轻提示</h2>
        <p>默认关闭。只有你主动开启后，才会在设定的本地时间显示一句温和邀请；不发送邮件、短信或推送。</p>
      </div>
      <div className="card">
        <label className="small">
          <input
            type="checkbox"
            checked={draft.enabled}
            onChange={(e) => setDraft({ ...draft, enabled: e.target.checked, channel: e.target.checked ? draft.channel : '' })}
          />
          {' '}开启应用内轻提示
        </label>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 12 }}>
          <label className="small">时间（本地）
            <input className="input" type="time" value={draft.time}
              onChange={(e) => setDraft({ ...draft, time: e.target.value })} />
          </label>
          <label className="small">时区
            <input className="input" value={draft.timezone} size={24}
              onChange={(e) => setDraft({ ...draft, timezone: e.target.value })} />
          </label>
          <button type="button" className="btn btn-quiet"
            onClick={() => setDraft({ ...draft, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })}>
            使用本地时区
          </button>
        </div>
        <label className="small" style={{ display: 'block', marginTop: 12 }}>
          <input type="checkbox" checked={draft.channel === 'in_app'}
            onChange={(e) => setDraft({ ...draft, channel: e.target.checked ? 'in_app' : '' })} />
          {' '}我明确授权「应用内轻提示」这一种渠道。不会订阅邮件、短信或浏览器推送。
        </label>
        {!canSave && <p className="small muted" style={{ marginTop: 8 }}>开启前请先勾选上面的应用内渠道授权。</p>}
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
          <button type="button" className="btn btn-primary" disabled={busy || !canSave}
            onClick={() => send({
              enabled: draft.enabled, time: draft.time, timezone: draft.timezone,
              channel: draft.channel, pausedUntil: draft.pausedUntil,
            })}>
            保存设置
          </button>
          <button type="button" className="btn btn-quiet" disabled={busy}
            onClick={() => send({ enabled: false, channel: '', time: draft.time, timezone: draft.timezone, pausedUntil: draft.pausedUntil })}>
            一键关闭
          </button>
        </div>
        <div style={{ marginTop: 14 }}>
          <p className="small muted">{paused && draft.pausedUntil ? `已暂停至 ${new Date(draft.pausedUntil).toLocaleString('zh-CN')}` : '当前未暂停'}</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
            {([1, 3, 7] as const).map((days) => (
              <button type="button" key={days} className="btn btn-ghost" disabled={busy}
                onClick={() => send({ action: 'pause', days })}>暂停 {days} 天</button>
            ))}
            <button type="button" className="btn btn-ghost" disabled={busy || !paused}
              onClick={() => send({
                enabled: draft.enabled, time: draft.time, timezone: draft.timezone,
                channel: draft.channel, pausedUntil: null,
              })}>恢复</button>
          </div>
        </div>
        {notice && <p className="small muted" style={{ marginTop: 10 }}>{notice}</p>}
      </div>
    </section>
  );
}
