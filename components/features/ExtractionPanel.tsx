'use client';

import { useCallback, useEffect, useState } from 'react';
import { describeFailure, readJsonSafe } from '@/lib/http/read-json-safe';

/**
 * P11.4b 反向沉淀面板：作品写完后作者主动提取「可沉淀思想」。
 * 候选只是建议：规则初筛在前、AI 补充一律标「AI 建议」且 pending，作者逐条确认/修改/拒绝才成资产。
 *
 * 样式沿用 --ui-* 令牌派生的全局类（card / btn / badge / input），不引入新依赖。
 */

type Candidate = {
  id: string;
  objectType: string;
  quote: string;
  status: string;
  generationSource: string | null;
  sourceChapterTitle: string;
  offset: number | null;
  length: number | null;
};

const OBJECT_LABELS: Record<string, string> = {
  claim: '观点', experience: '经历', evidence: '依据',
  counter: '反例', fact: '待验证事实', preference: '表达偏好',
};
const STATUS_LABELS: Record<string, string> = {
  pending: '待确认', confirmed: '已沉淀', modified: '已修改沉淀', rejected: '已拒绝',
};

export function ExtractionPanel({
  projectId, chapterId, chapterTitle, chapterBody, source,
}: {
  projectId: string;
  chapterId: string;
  chapterTitle: string;
  chapterBody: string;
  /** 正文来源（写作输出块）；缺省按章节来源落库 */
  source?: { outputId?: string; blockId?: string };
}) {
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [status, setStatus] = useState('pending');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string; text: string; reason: string } | null>(null);
  const outputId = source?.outputId ?? '';
  const blockId = source?.blockId ?? '';

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/extraction?projectId=${encodeURIComponent(projectId)}&status=${status}`);
      const result = await readJsonSafe<{ candidates: Candidate[] }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      setCandidates(result.data.candidates ?? []);
    } catch { setNotice('网络中断，读取候选失败'); }
  }, [projectId, status]);

  useEffect(() => { void load(); }, [load]);

  const post = async (payload: Record<string, unknown>) => {
    setBusy(true);
    setNotice('');
    try {
      const res = await fetch('/api/extraction', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = await readJsonSafe<{ message?: string; error?: string; ai?: { failure?: string } | null }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      const data = result.data;
      setNotice(data.error ?? `${data.message ?? '已处理'}${data.ai?.failure ? `（AI 建议未生成：${data.ai.failure}）` : ''}`);
      await load();
    } catch {
      setNotice('网络中断，请稍后重试');
    } finally { setBusy(false); }
  };

  const extract = (withAi: boolean) => post({
    action: 'extract', projectId, chapterId, chapterTitle, chapterBody, withAi,
    ...(outputId ? { outputId } : {}),
    ...(blockId ? { blockId } : {}),
  });

  const decide = async (candidateId: string, decision: 'confirmed' | 'rejected' | 'modified') => {
    await post({
      action: 'decide',
      candidateId,
      decision,
      ...(decision === 'confirmed' ? {} : {
        reason: editing?.reason.trim() || (decision === 'rejected' ? '这条不是我现在的判断' : ''),
      }),
      ...(decision === 'modified' && editing ? { content: editing.text } : {}),
    });
    setEditing(null);
  };

  return (
    <section className="card card-tight" style={{ padding: 16, display: 'grid', gap: 10 }}>
      <header style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <div>
          <span className="inst-k">EXTRACT / 反向沉淀</span>
          <p className="tiny muted" style={{ marginTop: 4, lineHeight: 1.7 }}>
            候选都带原文位置；AI 只补充建议，必须你逐条确认才进思想资产。
          </p>
        </div>
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="候选状态"
          className="input" style={{ maxWidth: 132 }}>
          {Object.entries(STATUS_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </header>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void extract(false)}>
          规则初筛候选
        </button>
        <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void extract(true)}>
          规则 + AI 补充建议
        </button>
      </div>

      {notice && <p className="small" role="status">{notice}</p>}

      <ul className="list" style={{ display: 'grid', gap: 8 }}>
        {candidates.length === 0 && <li className="tiny muted">没有{STATUS_LABELS[status]}的候选。</li>}
        {candidates.map((c) => (
          <li key={c.id} className="card card-tight" style={{ padding: 12, display: 'grid', gap: 6 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline' }}>
              <span className="badge" style={{ fontSize: 10 }}>{OBJECT_LABELS[c.objectType] ?? c.objectType}</span>
              {c.generationSource === 'ai' && <span className="badge badge-warn" style={{ fontSize: 10 }}>AI 建议</span>}
              <span className="tiny muted">{c.sourceChapterTitle || '本章'}</span>
              {c.offset !== null && <span className="tiny muted">位置 {c.offset}–{c.offset + (c.length ?? 0)}</span>}
            </div>
            <p className="small" style={{ whiteSpace: 'pre-wrap' }}>{c.quote}</p>
            {c.status === 'pending' ? (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void decide(c.id, 'confirmed')}>
                  确认沉淀
                </button>
                <button type="button" className="btn btn-quiet" disabled={busy}
                  onClick={() => setEditing({ id: c.id, text: c.quote, reason: '' })}>修改后沉淀</button>
                <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void decide(c.id, 'rejected')}>
                  拒绝
                </button>
              </div>
            ) : <p className="tiny muted">{STATUS_LABELS[c.status] ?? c.status}</p>}
            {editing?.id === c.id && c.status === 'pending' && (
              <div style={{ display: 'grid', gap: 8 }}>
                <textarea value={editing.text} rows={3} aria-label="修改后的内容" className="textarea"
                  onChange={(e) => setEditing({ ...editing, text: e.target.value })} />
                <input value={editing.reason} placeholder="为什么要这么改（必填）" className="input"
                  onChange={(e) => setEditing({ ...editing, reason: e.target.value })} />
                <button type="button" className="btn btn-primary" style={{ justifySelf: 'start' }}
                  disabled={busy || !editing.reason.trim()} onClick={() => void decide(c.id, 'modified')}>保存修改</button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
