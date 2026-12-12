'use client';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { describeFailure, readJsonSafe } from '@/lib/http/read-json-safe';
/** P11.4a 思想关系面板：作者查看两端、确认/排除 AI 建议，建立有凭据的 sourced_from。 */
type Candidate = { eventType: 'message' | 'action' | 'import'; sourceRef: string; label: string };
type EndpointView = {
  side: string; targetKind: string; targetId: string; targetProjectId: string | null;
  sourceRef: string; contentHash: string; offset: number | null; length: number | null; snapshotText: string;
};
type RelationView = {
  id: string; relationType: string; relationSemantic: string; status: string; source: string;
  reason: string; confirmedRef: string; fromEndpoints: EndpointView[]; toEndpoints: EndpointView[];
  confirmationBasis: { eventType: string; sourceRef: string; actor: string } | null;
};
const STATUS_LABEL: Record<string, string> = { pending: '待确认', confirmed: '已确认', excluded: '已排除' };
const TYPE_LABEL: Record<string, string> = {
  supports: '支持', refutes: '反驳', derives_from: '推导自', depends_on: '依赖于',
  contradicts: '冲突', related_to: '相关', sourced_from: '来源',
};
const KIND_LABEL: Record<string, string> = {
  idea_card: '思想卡', knowledge_source: '知识源', knowledge_chunk: '知识块', message: '消息', output_block: '输出块',
};
function endpointText(endpoints: EndpointView[]): string {
  return endpoints.map((e) => {
    const part = e.offset === null ? '' : `@${e.offset}${e.length ? `+${e.length}` : ''}`;
    return `${KIND_LABEL[e.targetKind] ?? e.targetKind} ${e.targetId.slice(0, 8)}${part} ${e.snapshotText.slice(0, 40)}`;
  }).join('；') || '思想卡端点';
}

export function IdeaRelationsPanel({ projectId }: { projectId: string }) {
  const [relations, setRelations] = useState<RelationView[]>([]);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [notice, setNotice] = useState('');
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});
  const [fromIdeaId, setFromIdeaId] = useState('');
  const [targetKind, setTargetKind] = useState('knowledge_source');
  const [targetId, setTargetId] = useState('');
  const [sourceRef, setSourceRef] = useState('');
  const [offset, setOffset] = useState('');
  const [createChoice, setCreateChoice] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/idea-relations?projectId=${encodeURIComponent(projectId)}`);
      const result = await readJsonSafe<{ relations?: RelationView[]; candidates?: Candidate[]; error?: string }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      setRelations(result.data.relations ?? []);
      setCandidates(result.data.candidates ?? []);
    } catch { setNotice('网络错误，请重试'); }
  }, [projectId]);
  useEffect(() => { void load(); }, [load]);

  async function registerEvent(candidate: Candidate): Promise<string> {
    const res = await fetch('/api/idea-relations', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'event', projectId, eventType: candidate.eventType, sourceRef: candidate.sourceRef }),
    });
    const result = await readJsonSafe<{ event?: { id: string }; error?: string }>(res);
    if (!result.ok) throw new Error(describeFailure(result));
    if (!result.data.event) throw new Error(result.data.error ?? '凭据登记失败');
    return result.data.event.id;
  }

  async function decide(relation: RelationView, mode: 'confirm' | 'reject') {
    setNotice('');
    try {
      if (mode === 'reject') {
        const reason = (rejectReasons[relation.id] ?? '').trim();
        const res = await fetch('/api/idea-relations', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'reject', projectId, relationId: relation.id, reason }),
        });
        const result = await readJsonSafe<{ error?: string }>(res);
        if (!result.ok) { setNotice(describeFailure(result)); return; }
        if (result.data.error) { setNotice(result.data.error); return; }
      } else {
        const candidate = candidates.find((c) => `${c.eventType}:${c.sourceRef}` === choices[relation.id]);
        if (!candidate) { setNotice('请选一条真实作者消息或操作作为确认依据'); return; }
        const eventId = await registerEvent(candidate);
        const res = await fetch('/api/idea-relations', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'confirm', projectId, relationId: relation.id, eventId }),
        });
        const result = await readJsonSafe<{ error?: string }>(res);
        if (!result.ok) { setNotice(describeFailure(result)); return; }
        if (result.data.error) { setNotice(result.data.error); return; }
      }
      setNotice(mode === 'confirm' ? '已确认关系并记录凭据。' : '已排除该建议。');
      await load();
    } catch (error) { setNotice(error instanceof Error ? error.message : '操作失败'); }
  }

  async function addSource(event: FormEvent) {
    event.preventDefault();
    setNotice('');
    if (!fromIdeaId || !targetId) { setNotice('请选择思想卡并填写来源对象 id'); return; }
    try {
      const candidate = candidates.find((c) => `${c.eventType}:${c.sourceRef}` === createChoice);
      const eventId = candidate ? await registerEvent(candidate) : undefined;
      const res = await fetch('/api/idea-relations', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'add', projectId, fromIdeaId, toIdeaId: fromIdeaId,
          relationType: 'sourced_from', relationSemantic: 'source',
          source: eventId ? 'user' : 'ai', eventId, reason: '作者标记的来源关系',
          toEndpoint: {
            targetKind, targetId, sourceRef: sourceRef || undefined,
            offset: offset ? Number(offset) : null, length: undefined,
          },
        }),
      });
      const result = await readJsonSafe<{ error?: string }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      if (result.data.error) { setNotice(result.data.error); return; }
      setNotice(eventId ? '来源关系已建立并记录凭据。' : 'AI 来源建议已保存，待你选消息确认。');
      setTargetId(''); setSourceRef(''); setOffset('');
      await load();
    } catch (error) { setNotice(error instanceof Error ? error.message : '操作失败'); }
  }

  const cardCandidates = candidates.filter((c) => c.eventType !== 'import');
  const candidateOptions = cardCandidates.map((c) => (
    <option key={`${c.eventType}:${c.sourceRef}`} value={`${c.eventType}:${c.sourceRef}`}>{c.label}</option>
  ));
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <article className="card card-tight" style={{ padding: 16, display: 'grid', gap: 10 }}>
        <span className="inst-k">RELATIONS / 思想关系</span>
        <p className="small muted">每条关系显示方向与两端来源；支持/反驳只有选真实消息或操作确认后才可作论证。</p>
        {relations.length === 0 && <p className="small">还没有关系，可从下方建立来源关系。</p>}
        {relations.map((relation) => (
          <div key={relation.id} className="card card-tight" style={{ padding: 12, display: 'grid', gap: 6 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline' }}>
              <strong className="small">{TYPE_LABEL[relation.relationType] ?? relation.relationType}</strong>
              <span className={`badge ${relation.status === 'confirmed' ? 'badge-pass' : 'badge-warn'}`} style={{ fontSize: 10 }}>
                {STATUS_LABEL[relation.status] ?? relation.status}
              </span>
              <span className="tiny muted">{relation.relationSemantic} · {relation.source === 'ai' ? '模型建议' : '作者建立'}</span>
            </div>
            <div className="tiny">起点：{endpointText(relation.fromEndpoints)}</div>
            <div className="tiny">终点：{endpointText(relation.toEndpoints)}</div>
            <div className="tiny muted">凭据：{relation.confirmationBasis
              ? `${relation.confirmationBasis.eventType} ${relation.confirmationBasis.sourceRef.slice(0, 8)} / ${relation.confirmationBasis.actor.slice(0, 8)}`
              : relation.confirmedRef ? relation.confirmedRef.slice(0, 24) : '未确认'}</div>
            {relation.status === 'pending' && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <select className="input" value={choices[relation.id] ?? ''}
                  onChange={(e) => setChoices((p) => ({ ...p, [relation.id]: e.target.value }))}>
                  <option value="">选择真实消息 / 作者操作</option>{candidateOptions}
                </select>
                <button type="button" className="btn btn-primary" onClick={() => void decide(relation, 'confirm')}>确认</button>
                <input className="input" placeholder="排除原因" value={rejectReasons[relation.id] ?? ''}
                  onChange={(e) => setRejectReasons((p) => ({ ...p, [relation.id]: e.target.value }))} />
                <button type="button" className="btn" onClick={() => void decide(relation, 'reject')}>排除</button>
              </div>
            )}
          </div>
        ))}
        {notice && <p className="small" role="status">{notice}</p>}
      </article>

      <form className="card card-tight" style={{ padding: 16, display: 'grid', gap: 10 }} onSubmit={addSource}>
        <span className="inst-k">NEW / 来源关系 sourced_from</span>
        <label className="field">思想卡 id<input className="input" value={fromIdeaId} onChange={(e) => setFromIdeaId(e.target.value)} placeholder="主张卡 uuid" /></label>
        <label className="field">来源类型<select className="input" value={targetKind} onChange={(e) => setTargetKind(e.target.value)}>
          {Object.entries(KIND_LABEL).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select></label>
        <label className="field">来源对象 id<input className="input" value={targetId} onChange={(e) => setTargetId(e.target.value)} placeholder="真实对象 uuid" /></label>
        <label className="field">来源出处（可空）<input className="input" value={sourceRef} onChange={(e) => setSourceRef(e.target.value)} /></label>
        <label className="field">定位偏移（可空）<input className="input" inputMode="numeric" value={offset} onChange={(e) => setOffset(e.target.value)} /></label>
        <label className="field">确认凭据（不选则存待确认建议）<select className="input" value={createChoice} onChange={(e) => setCreateChoice(e.target.value)}>
          <option value="">不确认，先存 AI 建议</option>{candidateOptions}
        </select></label>
        <button type="submit" className="btn btn-primary">建立来源关系</button>
      </form>
    </div>
  );
}
