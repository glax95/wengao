'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { readJsonSafe } from '@/lib/http/read-json-safe';

/** P13.1/P13.2 月历：有记录的日期柔和标记，一天多条只点亮一天；不强调断签。 */
export function JournalCalendar({ year, month }: { year: number; month: number }) {
  const [calendar, setCalendar] = useState<Record<string, number>>({});
  const [selected, setSelected] = useState<string>('');

  const from = `${year}-${String(month).padStart(2, '0')}-01`;
  const toDate = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const to = `${year}-${String(month).padStart(2, '0')}-${String(toDate).padStart(2, '0')}`;

  useEffect(() => {
    let alive = true;
    fetch(`/api/daily-entries?calendar=1&from=${from}&to=${to}`)
      .then(readJsonSafe<{ calendar: Record<string, number> }>)
      .then((res) => { if (alive && res.ok) setCalendar(res.data.calendar); })
      .catch(() => { /* 日历加载失败不阻断页面 */ });
    return () => { alive = false; };
  }, [from, to]);

  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const cells: (number | null)[] = [
    ...Array.from({ length: firstWeekday }, () => null),
    ...Array.from({ length: toDate }, (_, i) => i + 1),
  ];

  return (
    <section className="card card-tight" style={{ padding: 16, display: 'grid', gap: 10 }} aria-labelledby="journal-calendar-title">
      <p className="eyebrow" id="journal-calendar-title">CALENDAR / 记录日历</p>
      <p className="small muted">有记录的日期会亮起。一天写几笔都可以，日历只记这一天。</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 6, textAlign: 'center' }}>
        {['日', '一', '二', '三', '四', '五', '六'].map((d) => (
          <span key={d} className="small muted">{d}</span>
        ))}
        {cells.map((day, i) => {
          if (day === null) return <span key={`blank-${i}`} />;
          const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const count = calendar[iso] ?? 0;
          return (
            <button
              key={iso}
              type="button"
              onClick={() => setSelected(selected === iso ? '' : iso)}
              className="btn btn-quiet"
              title={count > 0 ? `${iso}：${count} 笔` : iso}
              style={{ padding: 6, background: count > 0 ? 'var(--ui-accent-soft, #f3e7d8)' : undefined }}
            >
              {day}
            </button>
          );
        })}
      </div>
      {selected && (
        <p className="small">
          {selected}：{calendar[selected] ?? 0} 笔。
          <Link href={`/journal?date=${selected}`}>查看当天记录 →</Link>
        </p>
      )}
    </section>
  );
}
