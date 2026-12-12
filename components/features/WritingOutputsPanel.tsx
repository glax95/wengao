'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { describeFailure, readJsonSafe } from '@/lib/http/read-json-safe';
import {
  CHANNEL_FAMILIES, CONTENT_FORMS, PURPOSES, blockTypesFor,
  channelFamilyLabel, contentFormLabel, purposeLabel,
  type ChannelFamily, type ContentForm, type WritingPurpose,
} from '@/lib/p11/taxonomy';

export type OutputView = {
  id: string; title: string; contentForm: string; primaryPurpose: string;
  channelFamily: string; workflowStatus: string; createdAt: string;
  ruleCount: number; toolCount: number; conflicts: string[];
};

type BlockView = {
  id: string; blockType: string; title: string; content: string;
  structured: Record<string, unknown>; sourceRefs: unknown[];
  confirmedBy: string | null; createdBy: string; contentVersion: number;
};

const BLOCK_LABEL: Record<string, string> = {
  section: '章节', claim: '论点', evidence: '论据', transition: '过渡',
  beat: '节拍', spoken: '口播', visual: '画面', caption: '字幕', cta: '行动号召',
  objective: '目标', module: '模块', lesson: '课时', activity: '活动', assessment: '测评',
  question: '问题', method: '方法', citation: '引用', limitation: '局限',
};

/** 结构化要点摘要：只展示非空标量，最多三条，避免整段 JSON 刷屏。 */
function structuredSummary(structured: Record<string, unknown>): string {
  const parts = Object.entries(structured ?? {})
    .filter(([, v]) => v !== null && v !== '' && typeof v !== 'object')
    .slice(0, 3)
    .map(([k, v]) => `${BLOCK_LABEL[k] ?? k}:${String(v).slice(0, 40)}`);
  return parts.join(' · ');
}

/** P11.3 作品面板：按形态选块类型、显示结构化要点、逐块确认 AI 草稿；沿用 UX-7 令牌。 */
export function WritingOutputsPanel({ projectId, initialOutputs }: { projectId: string; initialOutputs: OutputView[] }) {
  const [outputs, setOutputs] = useState(initialOutputs);
  const [title, setTitle] = useState('');
  const [form, setForm] = useState<ContentForm>('long_form');
  const [purpose, setPurpose] = useState<WritingPurpose>('share');
  const [channel, setChannel] = useState<ChannelFamily>('general');
  const [audience, setAudience] = useState('');
  const [valuePromise, setValuePromise] = useState('');
  const [callToAction, setCallToAction] = useState('');
  const [drafts, setDrafts] = useState<Record<string, { title: string; content: string; blockType: string; structured: string }>>({});
  const [blocks, setBlocks] = useState<Record<string, BlockView[]>>({});
  const [notice, setNotice] = useState('');

  async function loadBlocks(outputId: string) {
    try {
      const res = await fetch(`/api/writing-outputs/${outputId}/blocks`);
      const result = await readJsonSafe<{ blocks?: BlockView[] }>(res);
      if (result.ok) setBlocks((prev) => ({ ...prev, [outputId]: result.data.blocks ?? [] }));
    } catch { /* 列表加载失败不阻断创建 */ }
  }

  useEffect(() => { for (const output of initialOutputs) void loadBlocks(output.id); }, [initialOutputs]);

  async function createOutput(event: FormEvent) {
    event.preventDefault();
    setNotice('');
    try {
      const res = await fetch('/api/writing-outputs', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId, title,
          profile: {
            contentForm: form, primaryPurpose: purpose, channelFamily: channel,
            audience: { description: audience.trim() || '普通读者' },
            constraints: purpose === 'convert'
              ? { valuePromise: valuePromise.trim(), callToAction: callToAction.trim() }
              : {},
          },
        }),
      });
      const result = await readJsonSafe<{ output?: OutputView; error?: string }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      const data = result.data;
      if (!data.output) { setNotice(data.error ?? '创建失败'); return; }
      setOutputs((prev) => [{ ...data.output as OutputView, ruleCount: 0, toolCount: 0, conflicts: [] }, ...prev]);
      setTitle(''); setNotice('已创建作品并冻结首版 Profile 快照。');
    } catch { setNotice('网络错误，请重试'); }
  }

  async function addBlock(output: OutputView) {
    setNotice('');
    const draft = drafts[output.id] ?? { title: '', content: '', blockType: '', structured: '' };
    if (!draft.content.trim()) { setNotice('先写一段正文再添加块'); return; }
    let structured = {};
    if (draft.structured.trim()) {
      try { structured = JSON.parse(draft.structured) as Record<string, unknown>; }
      catch { setNotice('结构化要点必须是合法 JSON'); return; }
    }
    try {
      const res = await fetch(`/api/writing-outputs/${output.id}/blocks`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          blockType: draft.blockType || blockTypesFor(output.contentForm as ContentForm)[0] || 'section',
          title: draft.title, content: draft.content, structured,
        }),
      });
      const result = await readJsonSafe<{ error?: string }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      if (result.data.error) { setNotice(result.data.error); return; }
      setDrafts((prev) => ({ ...prev, [output.id]: { title: '', content: '', blockType: '', structured: '' } }));
      setNotice('已新增正文版本，旧版本保留。');
      await loadBlocks(output.id);
    } catch { setNotice('网络错误，请重试'); }
  }

  async function confirmBlock(output: OutputView, block: BlockView) {
    setNotice('');
    try {
      const res = await fetch(`/api/writing-outputs/${output.id}/blocks/${block.id}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'confirm' }),
      });
      const result = await readJsonSafe<{ error?: string }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      if (result.data.error) { setNotice(result.data.error); return; }
      setNotice('已确认该块，可作为正式正文导出。');
      await loadBlocks(output.id);
    } catch { setNotice('网络错误，请重试'); }
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 340px) minmax(0, 1fr)', gap: 14 }}>
      <form className="card card-tight" style={{ padding: 16, display: 'grid', gap: 10, alignContent: 'start' }} onSubmit={createOutput}>
        <span className="inst-k">NEW / 新建作品</span>
        <label className="field">标题<input className="input" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={300} /></label>
        <label className="field">内容形态<select className="input" value={form} onChange={(e) => setForm(e.target.value as ContentForm)}>{CONTENT_FORMS.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}</select></label>
        <label className="field">主要目的<select className="input" value={purpose} onChange={(e) => setPurpose(e.target.value as WritingPurpose)}>{PURPOSES.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}</select></label>
        <label className="field">渠道族<select className="input" value={channel} onChange={(e) => setChannel(e.target.value as ChannelFamily)}>{CHANNEL_FAMILIES.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}</select></label>
        <label className="field">写给谁<input className="input" value={audience} onChange={(e) => setAudience(e.target.value)} maxLength={2000} /></label>
        {purpose === 'convert' && (<>
          <label className="field">价值承诺<input className="input" value={valuePromise} onChange={(e) => setValuePromise(e.target.value)} required /></label>
          <label className="field">行动路径 CTA<input className="input" value={callToAction} onChange={(e) => setCallToAction(e.target.value)} required /></label>
        </>)}
        <button type="submit" className="btn btn-primary">创建作品</button>
        {notice && <p className="small" role="status">{notice}</p>}
      </form>

      <div style={{ display: 'grid', gap: 12, alignContent: 'start' }}>
        {outputs.length === 0 && <p className="small muted">还没有内容作品。旧章节仍在工作台原样读写，创建作品不会转换历史正文。</p>}
        {outputs.map((output) => {
          const draft = drafts[output.id] ?? { title: '', content: '', blockType: '', structured: '' };
          const types = blockTypesFor(output.contentForm as ContentForm);
          const rows = blocks[output.id] ?? [];
          return (
            <article key={output.id} className="card card-tight" style={{ padding: 16, display: 'grid', gap: 8 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline' }}>
                <strong className="small">{output.title}</strong>
                <span className="badge badge-pass" style={{ fontSize: 10 }}>{contentFormLabel(output.contentForm)}</span>
                <span className="tiny muted">{purposeLabel(output.primaryPurpose)} · {channelFamilyLabel(output.channelFamily)} · {output.workflowStatus}</span>
              </div>
              <div className="tiny muted" role="status">本次加载规则 {output.ruleCount} 条 / 工具 {output.toolCount} 个（来自冻结快照）</div>
              {output.conflicts.length > 0 && <div className="small" style={{ color: '#8a5a00' }}>冲突说明：{output.conflicts.join('；')}</div>}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <select className="input" value={draft.blockType} onChange={(e) => setDrafts((p) => ({ ...p, [output.id]: { ...draft, blockType: e.target.value } }))}>
                  <option value="">块类型（默认：{BLOCK_LABEL[types[0] ?? ''] ?? types[0]}）</option>
                  {types.map((t) => <option key={t} value={t}>{BLOCK_LABEL[t] ?? t}</option>)}
                </select>
                <input className="input" placeholder="块标题" value={draft.title} onChange={(e) => setDrafts((p) => ({ ...p, [output.id]: { ...draft, title: e.target.value } }))} />
              </div>
              <textarea className="textarea" placeholder="写一段正文，保存后形成新的内容版本" value={draft.content} onChange={(e) => setDrafts((p) => ({ ...p, [output.id]: { ...draft, content: e.target.value } }))} rows={3} />
              <input className="input" placeholder="结构化要点 JSON（可留空，如 {&quot;goal&quot;:&quot;学会写作&quot;}）" value={draft.structured} onChange={(e) => setDrafts((p) => ({ ...p, [output.id]: { ...draft, structured: e.target.value } }))} />
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-quiet" onClick={() => addBlock(output)}>添加正文块</button>
                <button type="button" className="btn btn-quiet" onClick={() => loadBlocks(output.id)}>刷新块</button>
                <a className="btn btn-quiet" href={`/api/writing-outputs/${output.id}/export?format=json`}>导出 JSON</a>
                <a className="btn btn-quiet" href={`/api/writing-outputs/${output.id}/export?format=md`}>导出 Markdown</a>
              </div>
              {rows.map((block) => {
                const pending = block.createdBy === 'ai' && !block.confirmedBy;
                const summary = structuredSummary(block.structured);
                return (
                  <div key={block.id} className="tiny" style={{ borderTop: '1px solid #ddd', paddingTop: 6 }}>
                    <span className="badge" style={{ fontSize: 10 }}>{BLOCK_LABEL[block.blockType] ?? block.blockType}</span>
                    {' '}<span className="muted">v{block.contentVersion} · {block.title || '未命名块'}</span>
                    {pending && <span className="badge" style={{ fontSize: 10, color: '#8a5a00' }}>待确认</span>}
                    {summary && <div className="muted">要点：{summary}</div>}
                    <div className="muted">{block.content.slice(0, 160)}</div>
                    {pending && <button type="button" className="btn btn-quiet" onClick={() => confirmBlock(output, block)}>确认该块</button>}
                  </div>
                );
              })}
            </article>
          );
        })}
      </div>
    </div>
  );
}
