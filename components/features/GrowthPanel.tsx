'use client';

import { useEffect, useState } from 'react';
import type { WorkView, WorkDetail } from '@/components/features/growth-view';
import { WorkDetailPanel } from '@/components/features/WorkDetailPanel';

/** 作品增长中心：作品档案列表 + 建档 + 打开详情（指标/复盘/实验）。 */
export function GrowthPanel({
  projectId,
  initialWorks,
}: {
  projectId: string;
  initialWorks: WorkView[];
}) {
  const [works, setWorks] = useState(initialWorks);
  const [selected, setSelected] = useState<string | null>(initialWorks[0]?.id ?? null);
  const [detail, setDetail] = useState<WorkDetail | null>(null);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!selected) {
      setDetail(null);
      return;
    }
    let alive = true;
    fetch(`/api/works/${selected}`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: WorkDetail | null) => { if (alive) setDetail(data); })
      .catch(() => { if (alive) setDetail(null); });
    return () => { alive = false; };
  }, [selected]);

  async function archive() {
    setNotice('');
    const res = await fetch('/api/works', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId }),
    });
    const data = (await res.json()) as { work?: WorkView; error?: string };
    if (!res.ok || !data.work) {
      setNotice(data.error ?? '建档失败');
      return;
    }
    setWorks((prev) => [data.work as WorkView, ...prev]);
    setSelected((data.work as WorkView).id);
    setNotice('已归档这本书，摘要为客观统计，未生成任何内容。');
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(220px, 0.8fr) minmax(0, 2fr)', gap: 14 }}>
      <div style={{ display: 'grid', gap: 10, alignContent: 'start' }}>
        <div className="inst-panel" style={{ padding: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="inst-k">WORKS / {works.length}</span>
            <button className="btn btn-quiet" onClick={archive}>归档当前书</button>
          </div>
          {notice && <p className="tiny" style={{ marginTop: 8, color: 'var(--inst-green)' }}>{notice}</p>}
        </div>
        {works.length === 0 ? (
          <div className="inst-panel" style={{ padding: 14 }}>
            <p className="tiny muted" style={{ lineHeight: 1.8 }}>
              还没有作品档案。点「归档当前书」把这本书存成作品，再补录发布数据、复盘与增长实验。
            </p>
          </div>
        ) : (
          <div className="rail" aria-label="作品列表">
            {works.map((w) => (
              <button
                key={w.id}
                className="rail-item"
                data-active={selected === w.id}
                onClick={() => setSelected(w.id)}
                style={{ textAlign: 'left', width: '100%', cursor: 'pointer' }}
              >
                <span style={{ display: 'grid', gap: 3 }}>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{w.title}</span>
                  <span className="tiny muted">
                    指标 {w.metricCount} · 实验 {w.experimentCount}{w.hasRetrospective ? ' · 已复盘' : ''}
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div>
        {detail ? (
          <WorkDetailPanel key={detail.work.id} initial={detail} />
        ) : (
          <div className="inst-panel" style={{ padding: 16 }}>
            <p className="small muted">选择一件作品查看详情，或先归档当前书。</p>
          </div>
        )}
      </div>
    </div>
  );
}
