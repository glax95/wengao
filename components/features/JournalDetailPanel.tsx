'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { readJsonSafe, describeFailure } from '@/lib/http/read-json-safe';
import { ENTRY_TYPE_LABELS } from '@/lib/p13/shared';
import { EntryRelationForm } from '@/components/features/EntryRelationForm';

type EntryView = {
  id: string; rawInput: string; currentText: string; localDate: string;
  entryType: string; backfilled: boolean; createdAt: string; updatedAt: string;
  edits: { textSnapshot: string; editedAt: string }[];
  relations: {
    id: string; targetKind: string; targetId: string; relationNote: string;
    /** P13.8.6 后端补充的可读字段；旧数据可能缺失，渲染时降级 */
    targetTitle?: string | null; semanticLabel?: string; available?: boolean;
  }[];
};

/** P13.1 记录详情：原文只读、当前正文可编辑、关联可解除、软删除前说明范围。 */
export function JournalDetailPanel({ entry }: { entry: EntryView }) {
  const router = useRouter();
  const [text, setText] = useState(entry.currentText);
  const [entryType, setEntryType] = useState(entry.entryType);
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [coach, setCoach] = useState<{
    runId: string;
    note: string;
    suggestions: { kind: string; basis: string; text: string; sourceExcerpt: string }[];
  } | null>(null);
  const [coaching, setCoaching] = useState(false);

  async function runCoach() {
    setCoaching(true);
    setNotice('');
    try {
      const res = await fetch(`/api/daily-entries/${entry.id}/coach`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      });
      const result = await readJsonSafe<{
        runId?: string; note?: string;
        proposal?: { suggestions: { kind: string; basis: string; text: string; sourceExcerpt: string }[] };
        error?: string;
      }>(res);
      if (!result.ok || !result.data.runId) { setNotice(result.ok ? (result.data.error ?? '整理失败') : describeFailure(result)); return; }
      setCoach({
        runId: result.data.runId,
        note: result.data.note ?? '',
        suggestions: result.data.proposal?.suggestions ?? [],
      });
    } catch {
      setNotice('整理失败，原文不受影响');
    } finally {
      setCoaching(false);
    }
  }

  async function acceptType() {
    if (!coach) return;
    const res = await fetch(`/api/daily-entries/${entry.id}/coach`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'acceptType', runId: coach.runId }),
    });
    if (res.ok) { setNotice('已采用这个类型。原文未改动。'); router.refresh(); }
    else setNotice('采用失败，请重试');
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setNotice('');
    try {
      const res = await fetch(`/api/daily-entries/${entry.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ currentText: text, entryType }),
      });
      const result = await readJsonSafe<{ entry?: unknown; error?: string }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      if (!result.data.entry) { setNotice(result.data.error ?? '保存失败'); return; }
      setNotice('已保存。原文仍完整保留，改动记入了历史。');
      router.refresh();
    } catch {
      setNotice('网络错误，内容还在这里');
    } finally {
      setSaving(false);
    }
  }

  async function removeRelation(relationId: string) {
    const res = await fetch(`/api/daily-entries/${entry.id}/relations?relationId=${relationId}`, { method: 'DELETE' });
    if (res.ok) router.refresh();
    else setNotice('解除关联失败，请重试');
  }

  async function removeEntry() {
    const res = await fetch(`/api/daily-entries/${entry.id}`, {
      method: 'DELETE', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    if (res.ok) router.push('/journal');
    else setNotice('删除失败，请重试');
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <section className="card card-tight" style={{ padding: 16, display: 'grid', gap: 10 }}>
        <p className="eyebrow">ORIGINAL / 原文（永久保留）</p>
        <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{entry.rawInput}</p>
        <p className="small muted">写于 {new Date(entry.createdAt).toLocaleString('zh-CN')} · 记录日 {entry.localDate}{entry.backfilled ? '（补录）' : ''}</p>
      </section>

      <form onSubmit={save} className="card card-tight" style={{ padding: 16, display: 'grid', gap: 10 }}>
        <p className="eyebrow">CURRENT / 当前正文（可编辑）</p>
        <textarea className="input" value={text} onChange={(e) => setText(e.target.value)} rows={6} maxLength={20000} style={{ width: '100%', resize: 'vertical' }} />
        <select className="input" value={entryType} onChange={(e) => setEntryType(e.target.value)} style={{ width: 'auto' }} aria-label="记录类型">
          <option value="">不分类</option>
          {(Object.entries(ENTRY_TYPE_LABELS) as [string, string][]).map(([id, label]) => (
            <option key={id} value={id}>{label}</option>
          ))}
        </select>
        <button type="submit" className="btn" disabled={saving}>{saving ? '保存中…' : '保存改动'}</button>
        {notice && <p className="small" role="status">{notice}</p>}
      </form>

      {entry.edits.length > 0 && (
        <section className="card card-tight" style={{ padding: 16 }}>
          <p className="eyebrow">HISTORY / 修改历史</p>
          {entry.edits.map((edit) => (
            <p key={edit.editedAt} className="small muted" style={{ whiteSpace: 'pre-wrap' }}>
              {new Date(edit.editedAt).toLocaleString('zh-CN')}：{edit.textSnapshot.slice(0, 120)}
            </p>
          ))}
        </section>
      )}

      <section className="card card-tight" style={{ padding: 16, display: 'grid', gap: 10 }}>
        <p className="eyebrow">COACH / 帮我整理（可选，不调模型）</p>
        {!coach ? (
          <button type="button" className="btn btn-quiet" onClick={runCoach} disabled={coaching}>
            {coaching ? '整理中…' : '帮我整理这一笔'}
          </button>
        ) : (
          <div style={{ display: 'grid', gap: 8 }}>
            <p className="small muted">{coach.note}</p>
            {coach.suggestions.map((s, i) => (
              <div key={i} style={{ borderLeft: '2px solid var(--ui-line, #ccc)', paddingLeft: 8 }}>
                <p className="small" style={{ margin: 0 }}>
                  <span className="badge">{s.basis === 'unconfirmed' ? '未确认推断' : s.basis === 'derived' ? '归纳' : '原文'}</span>
                  {' '}{s.text}
                </p>
                <p className="small muted" style={{ margin: '2px 0 0' }}>依据：{s.sourceExcerpt}</p>
              </div>
            ))}
            <button type="button" className="btn btn-quiet" onClick={acceptType}>采用建议的类型</button>
          </div>
        )}
      </section>

      <section className="card card-tight" style={{ padding: 16 }}>
        <p className="eyebrow">LINKS / 关联（解除不删对象）</p>
        {entry.relations.length === 0 ? (
          <p className="small muted">还没有关联。可以在下面连接到选题、思想卡、写作任务或知识资料。</p>
        ) : entry.relations.map((rel) => (
          <div key={rel.id} style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6, flexWrap: 'wrap' }}>
            <span className="badge">{rel.semanticLabel ?? rel.targetKind}</span>
            <span className="small">
              {rel.targetTitle ?? rel.targetId}
              {rel.available === false && <span className="muted">（已删除或归档）</span>}
            </span>
            <button type="button" className="btn btn-quiet" onClick={() => removeRelation(rel.id)}>解除</button>
          </div>
        ))}
        <EntryRelationForm entryId={entry.id} onLinked={() => router.refresh()} />
      </section>

      <section className="card card-tight" style={{ padding: 16 }}>
        <p className="eyebrow">DELETE / 删除</p>
        {!confirmDelete ? (
          <button type="button" className="btn btn-quiet" onClick={() => setConfirmDelete(true)}>删除这一笔</button>
        ) : (
          <div>
            <p className="small">将删除这条记录及其修改历史、关联关系；不会删除关联的选题、思想卡或作品。确认继续？</p>
            <button type="button" className="btn" onClick={removeEntry}>确认删除</button>
            <button type="button" className="btn btn-quiet" onClick={() => setConfirmDelete(false)}>取消</button>
          </div>
        )}
      </section>
    </div>
  );
}
