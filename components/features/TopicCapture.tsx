'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { describeFailure, readJsonSafe } from '@/lib/http/read-json-safe';

/**
 * P12.1 快速记录：只有输入框，不要求形态/目的/渠道/项目，保存不调模型。
 * 失败保留输入；成功可选跳转详情。
 */
export function TopicCapture({
  compact = false,
  onSaved,
}: {
  compact?: boolean;
  onSaved?: (id: string) => void;
}) {
  const router = useRouter();
  const [value, setValue] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    const text = value.trim();
    if (!text) { setNotice('先写一句想法'); return; }
    setSaving(true);
    setNotice('');
    try {
      const res = await fetch('/api/topics', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ rawInput: text }),
      });
      const result = await readJsonSafe<{ topic?: { id: string }; error?: string }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      if (!result.data.topic) { setNotice(result.data.error ?? '保存失败，请重试'); return; }
      setValue('');
      setNotice('已记入待整理。原文原样保留，随时可以再打磨。');
      if (onSaved) onSaved(result.data.topic.id);
      else router.push(`/topics/${result.data.topic.id}`);
    } catch {
      setNotice('网络错误，内容还在这里，可以重试');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="card card-tight" style={{ padding: compact ? 12 : 18, display: 'grid', gap: 10 }}>
      <label className="field">
        记下你现在想到的观点、问题、经历或内容灵感……
        <textarea
          className="textarea"
          rows={compact ? 3 : 4}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          maxLength={20000}
          placeholder="一句话就够，不用想好要写成什么"
        />
      </label>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? '保存中…' : '记入选题库'}</button>
        <span className="tiny muted">不用填形态、目的或读者；保存后随时可以补充。</span>
      </div>
      {notice && <p className="small" role="status">{notice}</p>}
    </form>
  );
}
