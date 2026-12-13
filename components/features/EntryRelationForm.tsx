'use client';
import { useState } from 'react';
import { z } from 'zod';
import { readJsonSafe, describeFailure } from '@/lib/http/read-json-safe';

const KINDS = [
  { value: 'topic', label: '选题' },
  { value: 'idea_card', label: '思想卡' },
  { value: 'writing_task', label: '写作任务' },
  { value: 'knowledge_source', label: '知识资料' },
] as const;

const SEMANTICS = [
  { value: 'source_of', label: '作为来源' },
  { value: 'developed_into', label: '发展为选题' },
  { value: 'cited_by', label: '被作品引用' },
  { value: 'related', label: '相关' },
] as const;

const candidateSchema = z.object({
  id: z.string(), title: z.string(), status: z.string(),
});
const searchSchema = z.object({ candidates: z.array(candidateSchema) });

type Kind = (typeof KINDS)[number]['value'];
type Candidate = z.infer<typeof candidateSchema>;

/**
 * P13.8.6 §7.2 记录详情「关联到」入口：搜索真实对象、按标题选择、指定关系语义。
 * 后端按 owner 与对象状态校验；这里只负责把用户意图发出去并如实反馈结果。
 */
export function EntryRelationForm({
  entryId,
  onLinked,
}: {
  entryId: string;
  onLinked: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Kind>('topic');
  const [semantic, setSemantic] = useState<(typeof SEMANTICS)[number]['value']>('source_of');
  const [keyword, setKeyword] = useState('');
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [selected, setSelected] = useState<Candidate | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  async function search() {
    if (!keyword.trim()) { setNotice('先输入关键词'); return; }
    setBusy(true);
    setNotice('');
    try {
      const res = await fetch(
        `/api/daily-entries/${entryId}/relations?targetKind=${kind}&search=${encodeURIComponent(keyword.trim())}`,
        { cache: 'no-store' },
      );
      const result = await readJsonSafe<unknown>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      const parsed = searchSchema.safeParse(result.data);
      if (!parsed.success) { setNotice('搜索结果格式不正确。'); return; }
      setCandidates(parsed.data.candidates);
      if (parsed.data.candidates.length === 0) setNotice('没有找到可关联的对象。');
    } catch {
      setNotice('搜索失败，稍后再试。');
    } finally {
      setBusy(false);
    }
  }

  async function link() {
    if (!selected) { setNotice('先选一个目标'); return; }
    setBusy(true);
    setNotice('');
    try {
      const res = await fetch(`/api/daily-entries/${entryId}/relations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ targetKind: kind, targetId: selected.id, semantic }),
      });
      const result = await readJsonSafe<{ relation?: { id: string }; error?: string }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      if (!result.data.relation) { setNotice(result.data.error ?? '建立关联失败'); return; }
      setNotice(`已关联到「${selected.title}」。`);
      setSelected(null);
      setCandidates([]);
      setKeyword('');
      onLinked();
    } catch {
      setNotice('网络错误，关联未建立。');
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-quiet" onClick={() => setOpen(true)} style={{ marginTop: 8 }}>
        关联到选题 / 思想卡 / 写作任务 →
      </button>
    );
  }

  return (
    <div style={{ marginTop: 10, display: 'grid', gap: 8 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <select className="input" value={kind} onChange={(e) => { setKind(e.target.value as Kind); setCandidates([]); setSelected(null); }} aria-label="关联对象类型" style={{ width: 'auto' }}>
          {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
        </select>
        <select className="input" value={semantic} onChange={(e) => setSemantic(e.target.value as typeof semantic)} aria-label="关系语义" style={{ width: 'auto' }}>
          {SEMANTICS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
        <input
          className="input"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder="输入标题关键词搜索"
          aria-label="搜索关联对象"
          style={{ flex: 1, minWidth: 160 }}
        />
        <button type="button" className="btn" onClick={() => void search()} disabled={busy}>搜索</button>
      </div>

      {candidates.length > 0 && (
        <ul style={{ listStyle: 'none', display: 'grid', gap: 4, margin: 0, padding: 0 }}>
          {candidates.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className="btn btn-quiet"
                onClick={() => setSelected(c)}
                aria-pressed={selected?.id === c.id}
                style={{ textAlign: 'left', width: '100%', borderColor: selected?.id === c.id ? 'var(--ui-accent)' : undefined }}
              >
                {c.title} <span className="small muted">（{c.status}）</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn" onClick={() => void link()} disabled={busy || !selected}>
          {busy ? '处理中…' : '建立关联'}
        </button>
        <button type="button" className="btn btn-quiet" onClick={() => { setOpen(false); setNotice(''); setCandidates([]); setSelected(null); }}>
          收起
        </button>
      </div>
      {notice && <p className="small" role="status" style={{ margin: 0 }}>{notice}</p>}
    </div>
  );
}
