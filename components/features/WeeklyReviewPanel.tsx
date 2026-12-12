'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { readJsonSafe, describeFailure } from '@/lib/http/read-json-safe';

type Highlight = {
  kind: string; basis: string; text: string; sourceEntryIds: string[]; sourceDates: string[];
};
type Review = {
  id: string; weekStart: string; weekEnd: string; version: number;
  insufficient: boolean; highlights: Highlight[]; createdAt: string;
};

const KIND_LABEL: Record<string, string> = {
  overview: '概览', recurring: '反复出现', new_idea: '新想法',
  open_question: '待解答', potential: '潜在选题',
};

/** P13.4 每周回顾：主动生成、逐条看来源、潜在选题确认后存 P12。 */
export function WeeklyReviewPanel() {
  const router = useRouter();
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [expanded, setExpanded] = useState<number | null>(null);

  async function generate() {
    setBusy(true);
    setNotice('');
    try {
      const res = await fetch('/api/weekly-reviews', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      });
      const result = await readJsonSafe<{
        review?: Review; insufficient?: boolean; highlights?: Highlight[]; error?: string;
      }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      if (result.data.error) { setNotice(result.data.error); return; }
      if (result.data.review) {
        setReview({
          ...result.data.review,
          highlights: result.data.highlights ?? result.data.review.highlights ?? [],
        });
        setNotice(result.data.insufficient
          ? '这一周还没有足够记录，先留下一笔吧。'
          : '已生成回顾。每条结论都可以展开看来源。');
      }
    } catch {
      setNotice('生成失败，原始记录不受影响');
    } finally {
      setBusy(false);
    }
  }

  async function saveTopic(index: number) {
    if (!review) return;
    const res = await fetch(`/api/weekly-reviews/${review.id}/save-topic`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ highlightIndex: index }),
    });
    const result = await readJsonSafe<{ topicId?: string; error?: string }>(res);
    if (result.ok && result.data.topicId) {
      setNotice('已保存到选题库（待整理），没有自动开题。');
      router.refresh();
    } else {
      setNotice(result.ok ? (result.data.error ?? '保存失败') : describeFailure(result));
    }
  }

  return (
    <section className="card card-tight" style={{ padding: 16, display: 'grid', gap: 12 }} aria-labelledby="weekly-review-title">
      <div>
        <p className="eyebrow" id="weekly-review-title">WEEKLY / 每周思想回顾</p>
        <p className="small muted">回看这一周的积累：反复出现的主题、待解答的问题、可能值得发展的选题。每条都能看到依据。</p>
      </div>
      <button type="button" className="btn btn-quiet" onClick={generate} disabled={busy}>
        {busy ? '生成中…' : '生成本周回顾'}
      </button>
      {notice && <p className="small" role="status">{notice}</p>}
      {review && !review.insufficient && (
        <div style={{ display: 'grid', gap: 10 }}>
          <p className="small muted">{review.weekStart} 至 {review.weekEnd} · 第 {review.version} 版</p>
          {review.highlights.map((h, i) => (
            <div key={i} className="card card-tight" style={{ padding: 10 }}>
              <p style={{ margin: 0 }}>
                <span className="badge">{KIND_LABEL[h.kind] ?? h.kind}</span>
                {h.basis === 'unconfirmed' && <span className="badge badge-warn">未确认推断</span>}
                {' '}{h.text}
              </p>
              <button type="button" className="btn btn-quiet" style={{ marginTop: 6 }}
                onClick={() => setExpanded(expanded === i ? null : i)}>
                {expanded === i ? '收起来源' : `查看来源（${h.sourceEntryIds.length} 笔）`}
              </button>
              {expanded === i && (
                <div style={{ marginTop: 6, display: 'grid', gap: 4 }}>
                  {h.sourceDates.map((d, j) => (
                    <p key={j} className="small muted" style={{ margin: 0 }}>{d}</p>
                  ))}
                  <p className="small muted">记录 ID：{h.sourceEntryIds.slice(0, 5).join('、')}{h.sourceEntryIds.length > 5 ? '…' : ''}</p>
                </div>
              )}
              {h.kind === 'potential' && (
                <button type="button" className="btn" style={{ marginTop: 6 }} onClick={() => saveTopic(i)}>
                  保存到选题库
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
