'use client';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { readJsonSafe, describeFailure } from '@/lib/http/read-json-safe';
import { detectBrowserTimezone } from '@/lib/p13/date';

const stateSchema = z.object({
  timezone: z.string(),
  source: z.enum(['owner', 'default']),
});

const COMMON_ZONES = [
  'Asia/Shanghai', 'Asia/Hong_Kong', 'Asia/Taipei', 'Asia/Tokyo', 'Asia/Singapore',
  'Europe/London', 'Europe/Paris', 'America/New_York', 'America/Los_Angeles', 'Australia/Sydney',
];

/**
 * P13.8.1：时区查看与修改。
 * 首次进入若从未设置过，按浏览器时区自动初始化；用户可在这里改。
 * 改时区只影响此后写入的记录归属日期，历史记录不重算。
 */
export function TimezonePanel() {
  const [value, setValue] = useState('');
  const [saved, setSaved] = useState<{ timezone: string; source: 'owner' | 'default' } | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    async function load() {
      const res = await fetch('/api/settings/timezone', { cache: 'no-store' });
      const result = await readJsonSafe<unknown>(res);
      if (!alive) return;
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      const parsed = stateSchema.safeParse(result.data);
      if (!parsed.success) { setNotice('时区信息格式不正确。'); return; }
      setSaved(parsed.data);
      setValue(parsed.data.timezone);

      // 从未设置过：用浏览器时区做一次性初始化，写入后不再覆盖。
      if (parsed.data.source === 'default') {
        const detected = detectBrowserTimezone();
        const initRes = await fetch('/api/settings/timezone', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ timezone: detected.timezone, initOnly: true }),
        });
        const initResult = await readJsonSafe<{ timezone?: string; source?: string }>(initRes);
        if (!alive) return;
        if (initResult.ok && initResult.data.timezone) {
          setValue(initResult.data.timezone);
          setSaved({ timezone: initResult.data.timezone, source: 'owner' });
          setNotice(detected.source === 'fallback'
            ? '没能读到浏览器时区，先按 Asia/Shanghai 记录。可以在这里改成你所在时区。'
            : `已按浏览器时区设为 ${initResult.data.timezone}，可以改。`);
        }
      }
    }
    load().catch(() => { if (alive) setNotice('暂时读不到时区设置。'); });
    return () => { alive = false; };
  }, []);

  async function save() {
    if (!value.trim() || busy) return;
    setBusy(true);
    setNotice('');
    try {
      const res = await fetch('/api/settings/timezone', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ timezone: value.trim() }),
      });
      const result = await readJsonSafe<{ timezone?: string; source?: string; error?: string }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      if (!result.data.timezone) { setNotice(result.data.error ?? '保存失败'); return; }
      setSaved({ timezone: result.data.timezone, source: 'owner' });
      setNotice('已保存。之后的记录按新时区归日，历史记录不变。');
    } catch {
      setNotice('网络错误，设置未保存。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" style={{ marginTop: 16 }} aria-labelledby="tz-title">
      <p className="eyebrow">TIMEZONE / 时区</p>
      <h2 id="tz-title" style={{ fontSize: 18, margin: '8px 0' }}>记录按哪个时区算日期</h2>
      <p className="small muted">
        今天的记录、日历、每周回顾和提醒都按这个时区判断日期。
        改时区只影响之后写的记录，已经记下的日期不会变。
      </p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginTop: 12 }}>
        <input
          className="input"
          list="tz-options"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="Asia/Shanghai"
          aria-label="IANA 时区"
          style={{ maxWidth: 260 }}
        />
        <datalist id="tz-options">
          {COMMON_ZONES.map((tz) => <option key={tz} value={tz} />)}
        </datalist>
        <button type="button" className="btn" onClick={() => void save()} disabled={busy || !value.trim()}>
          {busy ? '保存中…' : '保存时区'}
        </button>
        {saved && (
          <span className="small muted">
            当前：{saved.timezone}
            {saved.source === 'default' ? '（默认值，尚未确认）' : '（已设置）'}
          </span>
        )}
      </div>
      {notice && <p className="small" role="status" style={{ marginTop: 8 }}>{notice}</p>}
    </section>
  );
}
