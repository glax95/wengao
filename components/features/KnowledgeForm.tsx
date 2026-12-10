'use client';

import { useRef, useState } from 'react';

export type SourceView = {
  id: string;
  name: string;
  kind: string;
  enabled: boolean;
  contentLength: number;
  createdAt: string;
};

type Kind = 'paste' | 'file' | 'api';

const KIND_LABELS: Record<Kind, string> = {
  paste: '粘贴资料',
  file: '上传文件',
  api: '外部连接',
};

/** 知识源登记表单：粘贴/文件读文本走 content，最小 API 登记凭证（服务端加密）。 */
export function KnowledgeForm({
  projectId,
  onAdded,
}: {
  projectId: string;
  onAdded: (source: SourceView) => void;
}) {
  const [kind, setKind] = useState<Kind>('paste');
  const [name, setName] = useState('');
  const [content, setContent] = useState('');
  const [credential, setCredential] = useState('');
  const [fileName, setFileName] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  async function submit() {
    setNotice('');
    if (!name.trim()) { setNotice('先给它起个名字'); return; }
    setBusy(true);
    try {
      const body: Record<string, string> = {
        projectId,
        name: name.trim(),
        kind,
        content,
        credential: credential.trim(),
      };
      const res = await fetch('/api/knowledge', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as { source?: SourceView; error?: string };
      if (!res.ok || !data.source) { setNotice(data.error ?? '保存失败'); return; }
      onAdded(data.source);
      setName(''); setContent(''); setCredential(''); setFileName('');
      if (fileRef.current) fileRef.current.value = '';
      setNotice('已保存。研究员现在能检索到它。');
    } catch {
      setNotice('网络错误，请重试');
    } finally {
      setBusy(false);
    }
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    const textExt = /\.(txt|md|csv|json|log)$/i.test(file.name);
    const textMime = file.type === '' || /^(text\/|application\/(json|csv))/i.test(file.type);
    if (!textExt || !textMime) {
      setNotice('只支持 txt / md / csv / json / log 纯文本文件');
      setFileName('');
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setNotice('文件太大，最多 2 MB');
      setFileName('');
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    setNotice('');
    setFileName(file.name);
    if (!name.trim()) setName(file.name.replace(/\.[^.]+$/, ''));
    const text = await file.text();
    // 明显的二进制污染（含大量 NUL）不落库
    if (text.includes('\u0000')) {
      setNotice('这个文件像是二进制，不按文本导入');
      setFileName('');
      setContent('');
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    setContent(text.slice(0, 200_000));
  }

  return (
    <div className="inst-panel" style={{ padding: 16, display: 'grid', gap: 14 }}>
      <span className="inst-k">ADD SOURCE / 登记知识源</span>
      <nav style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }} aria-label="知识源类型">
        {(Object.keys(KIND_LABELS) as Kind[]).map((k) => (
          <button
            key={k}
            type="button"
            className="btn btn-quiet"
            data-active={kind === k}
            aria-pressed={kind === k}
            onClick={() => { setKind(k); setNotice(''); }}
            style={{ padding: '5px 12px', fontFamily: 'var(--font-mono)' }}
          >
            {KIND_LABELS[k]}
          </button>
        ))}
      </nav>

      <div className="field">
        <label className="label" htmlFor="kn-name">名称<span className="label-note">给这份资料起个名字</span></label>
        <input id="kn-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：写作是门手艺·拆书笔记" />
      </div>

      {kind === 'file' && (
        <div className="field">
          <label className="label" htmlFor="kn-file">选择文件<span className="label-note">仅 txt / md / csv 等纯文本</span></label>
          <input id="kn-file" ref={fileRef} type="file" accept=".txt,.md,.csv,.json,.log" onChange={(e) => onFile(e.target.files?.[0])} />
          {fileName && <span className="tiny muted">已读取：{fileName}（{content.length} 字）</span>}
        </div>
      )}

      {kind === 'api' && (
        <div className="field">
          <label className="label" htmlFor="kn-cred">连接凭证<span className="label-note">服务端加密保存，页面不显示</span></label>
          <input id="kn-cred" className="input" type="password" value={credential} onChange={(e) => setCredential(e.target.value)} placeholder="API Key 或连接串" autoComplete="off" />
        </div>
      )}

      <div className="field">
        <label className="label" htmlFor="kn-content">
          {kind === 'api' ? '资料摘要' : '内容'}
          <span className="label-note">
            {kind === 'api' ? 'P2 不实时拉取；把摘要粘贴进来，研究员就能带出处检索到它' : '研究员按这段文本检索'}
          </span>
        </label>
        <textarea id="kn-content" className="textarea" rows={7} value={content} onChange={(e) => setContent(e.target.value)} placeholder={kind === 'api' ? '把外部资料的摘要粘贴进来……' : '把资料原文粘贴进来……'} />
      </div>

      {kind === 'api' && (
        <p className="tiny muted">P2 只登记连接与摘要，暂不实时拉取；接入真实外部检索在后续阶段。凭证可随时撤销。</p>
      )}

      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" className="btn btn-primary" onClick={submit} disabled={busy}>
          {busy ? '保存中…' : '保存知识源'}
        </button>
        {notice && <span className="small muted">{notice}</span>}
      </div>
    </div>
  );
}
