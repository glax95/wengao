'use client';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import Link from 'next/link';
import { readJsonSafe, describeFailure } from '@/lib/http/read-json-safe';
import { ENTRY_TYPE_LABELS, type EntryType } from '@/lib/p13/shared';
import { detectBrowserTimezone } from '@/lib/p13/date';

const DRAFT_KEY = 'wengao-p13-daily-draft-v1';

type Saved = { id: string; localDate: string };

/** P13.1 首页「今天，留下一笔」：一句话即可保存；本地草稿 + 幂等键 + 快捷键。 */
export function DailyCapture({ compact = false }: { compact?: boolean }) {
  const [value, setValue] = useState('');
  const [entryType, setEntryType] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);
  const requestKeyRef = useRef('');

  // 恢复本地草稿（仅未保存内容，绝不当作云端记录）。
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(DRAFT_KEY);
      if (raw) {
        const draft = JSON.parse(raw) as { text?: string; entryType?: string; requestKey?: string };
        setValue(typeof draft.text === 'string' ? draft.text : '');
        if (draft.entryType) setEntryType(draft.entryType);
        requestKeyRef.current = typeof draft.requestKey === 'string' ? draft.requestKey : '';
      }
    } catch { /* 草稿不可用不阻断记录 */ }
  }, []);

  function persistDraft(text: string, type: string) {
    try {
      if (!requestKeyRef.current) requestKeyRef.current = crypto.randomUUID();
      window.localStorage.setItem(DRAFT_KEY, JSON.stringify({ text, entryType: type, requestKey: requestKeyRef.current }));
    } catch { /* 存储失败不阻断保存 */ }
  }

  function onChange(text: string) {
    setValue(text);
    persistDraft(text, entryType);
  }

  function onTypeChange(type: string) {
    setEntryType(type);
    persistDraft(value, type);
  }

  async function save() {
    const text = value.trim();
    if (!text || saving) return;
    if (!requestKeyRef.current) requestKeyRef.current = crypto.randomUUID();
    let key = requestKeyRef.current; // 重试复用同一幂等键
    setSaving(true);
    setNotice('');
    try {
      const res = await fetch('/api/daily-entries', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          rawInput: text,
          requestKey: key,
          entryType,
          // P13.8.1：首次保存会用这个浏览器时区初始化 owner 时区；已有设置不覆盖。
          timezone: detectBrowserTimezone().timezone,
        }),
      });

      // P13.8.2 冲突：同一请求键被用于不同内容。必须换新键再存，
      // 绝不能把旧记录当成「新内容已保存」。
      if (res.status === 409) {
        key = crypto.randomUUID();
        requestKeyRef.current = key;
        persistDraft(text, entryType);
        setNotice('上次保存的请求标识已用过，已为你换一个，请再点一次保存。内容还在这里。');
        return;
      }

      const result = await readJsonSafe<{
        entry?: { id: string; localDate: string; backfilled: boolean };
        outcome?: 'created' | 'idempotent_replay';
        error?: string;
      }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      if (!result.data.entry) { setNotice(result.data.error ?? '保存失败，请重试'); return; }

      // 成功（新建或幂等命中）：清草稿、换幂等键、清空输入，但保留详情入口。
      window.localStorage.removeItem(DRAFT_KEY);
      requestKeyRef.current = '';
      setValue('');
      setSaved({ id: result.data.entry.id, localDate: result.data.entry.localDate });
      setNotice(result.data.outcome === 'idempotent_replay'
        ? '这一笔之前已经保存成功了（网络重试），没有重复记录。'
        : '已留下这一笔。原文原样保存，随时可回看。');
    } catch {
      // 结果未知：保留输入与同一个请求键，下次重试即幂等命中，不会产生两条。
      setNotice('网络错误，结果未知。内容还在这里，再点一次保存不会重复记一条。');
    } finally {
      setSaving(false);
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void save();
  }

  // Cmd/Ctrl+Enter 保存，不与换行冲突。
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      void save();
    }
  }

  return (
    <form onSubmit={onSubmit} className="card card-tight" style={{ padding: compact ? 14 : 18, display: 'grid', gap: 10 }} aria-label="今天，留下一笔">
      <textarea
        className="input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder="今天有什么值得记下来的？一个想法、一件经历、一个问题，都可以。"
        rows={compact ? 3 : 4}
        maxLength={20000}
        style={{ resize: 'vertical', width: '100%' }}
      />
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <select className="input" value={entryType} onChange={(e) => onTypeChange(e.target.value)} aria-label="记录类型（可选）" style={{ width: 'auto' }}>
          <option value="">不分类</option>
          {(Object.entries(ENTRY_TYPE_LABELS) as [EntryType, string][]).map(([id, label]) => (
            <option key={id} value={id}>{label}</option>
          ))}
        </select>
        <button type="submit" className="btn" disabled={saving || !value.trim()}>
          {saving ? '保存中…' : '留下这一笔'}
        </button>
        <span className="small muted">⌘/Ctrl + Enter 保存 · 草稿自动留在本机</span>
      </div>
      {notice && <p className="small" role="status">{notice}</p>}
      {saved && (
        <p className="small">
          <Link href={`/journal/${saved.id}`}>打开这一笔 →</Link>
          <span className="muted"> · {saved.localDate}</span>
        </p>
      )}
    </form>
  );
}
