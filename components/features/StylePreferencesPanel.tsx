'use client';

import { useCallback, useEffect, useState } from 'react';
import { describeFailure, readJsonSafe } from '@/lib/http/read-json-safe';

/**
 * P11.4b 作者偏好管理面板：查看 / 确认 / 修改 / 启用 / 停用 / 归档。
 * 只有「启用中的 preferred」才进起草 Prompt；观察与建议只展示，不冒充作者确认。
 *
 * 样式沿用 --ui-* 令牌派生的全局类（card / btn / badge / input），不引入新依赖。
 */

type Preference = {
  id: string;
  dimension: string;
  dimensionLabel: string;
  mode: string;
  enabled: boolean;
  status: string;
  text: string;
  scopeLabel: string;
  scopeLevel: string;
};

const DIMENSIONS: Array<{ id: string; label: string }> = [
  { id: 'sentence-length', label: '句子长度' },
  { id: 'tone', label: '叙述口吻' },
  { id: 'evidence-style', label: '论据用法' },
  { id: 'structure', label: '段落结构' },
  { id: 'opening', label: '开头方式' },
];

const STATUS_LABELS: Record<string, string> = {
  preferred: '启用中',
  disabled: '已停用',
  archived: '已归档',
};

const MODE_LABELS: Record<string, string> = {
  preferred: '作者确认',
  observed: '观察所得',
  suggested: '系统建议',
};

export function StylePreferencesPanel({
  projectId,
  forms,
  purposes,
  channels,
}: {
  projectId: string;
  forms: Array<{ id: string; label: string }>;
  purposes: Array<{ id: string; label: string }>;
  channels: Array<{ id: string; label: string }>;
}) {
  const [preferences, setPreferences] = useState<Preference[]>([]);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState({
    dimension: 'tone',
    text: '',
    form: '',
    purpose: '',
    channel: '',
  });

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/style-preferences?projectId=${encodeURIComponent(projectId)}`);
      const result = await readJsonSafe<{ preferences: Preference[] }>(res);
      if (!result.ok) {
        setNotice(describeFailure(result));
        return;
      }
      setPreferences(result.data.preferences ?? []);
    } catch {
      setNotice('网络中断，读取偏好失败');
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const post = async (payload: Record<string, unknown>) => {
    setBusy(true);
    try {
      const res = await fetch('/api/style-preferences', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = await readJsonSafe<{ message?: string; error?: string }>(res);
      if (!result.ok) {
        setNotice(describeFailure(result));
        return;
      }
      setNotice(result.data.error ?? result.data.message ?? '已处理');
      await load();
    } catch {
      setNotice('网络中断，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!draft.text.trim()) {
      setNotice('偏好内容不能为空');
      return;
    }
    await post({
      action: 'set',
      projectId,
      dimension: draft.dimension,
      mode: 'preferred',
      enabled: true,
      text: draft.text.trim(),
      ...(draft.form ? { scopeForm: draft.form } : {}),
      ...(draft.purpose ? { scopePurpose: draft.purpose } : {}),
      ...(draft.channel ? { scopeChannelFamily: draft.channel } : {}),
    });
    setDraft({ dimension: draft.dimension, text: '', form: '', purpose: '', channel: '' });
  };

  return (
    <section className="card card-tight" style={{ padding: 16, display: 'grid', gap: 10 }}>
      <header>
        <span className="inst-k">PREFERENCES / 我的表达偏好</span>
        <p className="tiny muted" style={{ marginTop: 4, lineHeight: 1.7 }}>
          只有你确认并启用的偏好会进起草；作用域越具体越优先（单一输出 &gt; 渠道 &gt; 目的 &gt; 形态 &gt; 项目 &gt; 全局）。
        </p>
      </header>

      {notice && <p className="small" role="status">{notice}</p>}

      <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
        <label className="field">
          维度
          <select value={draft.dimension} onChange={(e) => setDraft({ ...draft, dimension: e.target.value })} className="input">
            {DIMENSIONS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
          </select>
        </label>
        <label className="field">
          作用域（全空=全局）
          <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <select value={draft.form} onChange={(e) => setDraft({ ...draft, form: e.target.value })}
              className="input" aria-label="内容形态" style={{ flex: '1 1 96px' }}>
              <option value="">形态不限</option>
              {forms.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
            <select value={draft.purpose} onChange={(e) => setDraft({ ...draft, purpose: e.target.value })}
              className="input" aria-label="写作目的" style={{ flex: '1 1 96px' }}>
              <option value="">目的不限</option>
              {purposes.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
            <select value={draft.channel} onChange={(e) => setDraft({ ...draft, channel: e.target.value })}
              className="input" aria-label="渠道族" style={{ flex: '1 1 96px' }}>
              <option value="">渠道不限</option>
              {channels.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          </span>
        </label>
      </div>

      <textarea
        value={draft.text}
        onChange={(e) => setDraft({ ...draft, text: e.target.value })}
        placeholder="例如：多用短句，一句话说清一个意思"
        rows={2}
        className="textarea"
        aria-label="偏好内容"
      />
      <button type="button" className="btn btn-primary" style={{ justifySelf: 'start' }}
        disabled={busy} onClick={() => void save()}>
        确认并启用
      </button>

      <ul className="list" style={{ display: 'grid', gap: 8 }}>
        {preferences.length === 0 && <li className="tiny muted">还没有偏好。你确认过的写法才会出现在这里。</li>}
        {preferences.map((p) => (
          <li key={p.id} className="card card-tight" style={{ padding: 12, display: 'grid', gap: 6 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline' }}>
              <span className="badge" style={{ fontSize: 10 }}>{p.dimensionLabel}</span>
              <span className="tiny muted">{MODE_LABELS[p.mode] ?? p.mode} · {STATUS_LABELS[p.status] ?? p.status}</span>
              <span className="badge" style={{ fontSize: 10 }}>{p.scopeLabel}</span>
            </div>
            <p className="small">{p.text}</p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {p.status !== 'preferred' && (
                <button type="button" className="btn btn-quiet" disabled={busy}
                  onClick={() => void post({ action: 'enable', preferenceId: p.id })}>启用</button>
              )}
              {p.status === 'preferred' && (
                <button type="button" className="btn btn-quiet" disabled={busy}
                  onClick={() => void post({ action: 'disable', preferenceId: p.id })}>停用</button>
              )}
              {p.status !== 'archived' && (
                <button type="button" className="btn btn-quiet" disabled={busy}
                  onClick={() => void post({ action: 'archive', preferenceId: p.id })}>归档</button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
