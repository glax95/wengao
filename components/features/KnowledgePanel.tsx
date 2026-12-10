'use client';

import { useState } from 'react';
import Link from 'next/link';
import { KnowledgeForm, type SourceView } from '@/components/features/KnowledgeForm';

const KIND_LABELS: Record<string, string> = {
  paste: '粘贴',
  file: '文件',
  api: '外部连接',
};

/** 知识库管理：登记表单 + 已接入列表 + 撤销（清凭证禁用，不物理删历史）。 */
export function KnowledgePanel({
  projectId,
  initialSources,
}: {
  projectId: string;
  initialSources: SourceView[];
}) {
  const [sources, setSources] = useState(initialSources);
  const [notice, setNotice] = useState('');

  function onAdded(source: SourceView) {
    setSources((prev) => [source, ...prev]);
  }

  async function onRevoke(id: string) {
    setNotice('');
    try {
      const res = await fetch('/api/knowledge', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sourceId: id }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setNotice(data.error ?? '撤销失败');
        return;
      }
      setSources((prev) => prev.map((s) => s.id === id ? { ...s, enabled: false } : s));
      setNotice('已撤销连接，凭证已清除。');
    } catch {
      setNotice('网络错误，请重试');
    }
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 14 }}>
      <KnowledgeForm projectId={projectId} onAdded={onAdded} />

      <div style={{ display: 'grid', gap: 12, alignContent: 'start' }}>
        <div className="inst-panel" style={{ padding: 16 }}>
          <span className="inst-k">INDEX / 已接入 {sources.length}</span>
          <p className="tiny muted" style={{ marginTop: 8, lineHeight: 1.7 }}>
            在工作台对话里说「帮我找资料」，研究员会检索这些来源，逐条给出处与反证。
            <Link href={`/studio/${projectId}/workbench`} style={{ color: 'var(--inst-green)' }}> 去工作台 →</Link>
          </p>
          {notice && <p className="small" style={{ marginTop: 8 }}>{notice}</p>}
        </div>

        {sources.length === 0 ? (
          <p className="small muted">还没有知识源。用左边的表单粘贴一段资料，或上传一个纯文本文件。</p>
        ) : (
          sources.map((s) => (
            <article key={s.id} className="card card-tight">
              <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
                <strong className="small">{s.name}</strong>
                <span className="badge badge-pass" style={{ fontSize: 10 }}>{KIND_LABELS[s.kind] ?? s.kind}</span>
                {!s.enabled && <span className="badge badge-warn" style={{ fontSize: 10 }}>已撤销</span>}
              </div>
              <p className="tiny muted" style={{ marginTop: 8 }}>
                {s.contentLength.toLocaleString()} 字 · {new Date(s.createdAt).toLocaleString('zh-CN')}
              </p>
              {s.enabled && (
                <button type="button" className="btn btn-danger" style={{ marginTop: 10, padding: '4px 10px', fontSize: 12 }}
                  onClick={() => onRevoke(s.id)}>
                  撤销连接
                </button>
              )}
            </article>
          ))
        )}
      </div>
    </div>
  );
}
