'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';

type Candidate = {
  id: string; title: string; oneLine?: string | undefined; why: string; coreQuestion?: string | undefined;
  angle?: string | undefined; discoveryReason?: string | undefined; status: string;
  opportunityTypes: string[]; materialSufficiency?: string | undefined; gapsJson?: string[] | undefined;
  sourceRefs: Array<{ type: string; id: string; excerpt?: string | undefined }>;
  createdAt: string; version?: number | undefined;
};
type Detail = { candidate: Candidate; sources: Array<{ sourceType: string; sourceId: string; excerpt: string; relation: string }>; events: Array<{ action: string; actor: string; createdAt: string }> };

const STATUS_LABEL: Record<string, string> = {
  new: '新发现', pending_review: '待判断', accepted: '已采用', snoozed: '已暂缓',
  merged: '已合并', rejected: '不采用', in_progress: '创作中', completed: '已完成',
  pending: '待处理', confirmed: '已确认',
};
const TYPE_LABEL: Record<string, string> = {
  personal_experience: '个人经历', insight: '思想洞察', knowledge_link: '知识关联',
  content_extension: '内容延伸', collision: '思想碰撞',
};
const FILTERS = ['new', 'pending_review', 'accepted', 'snoozed', 'in_progress', 'completed', 'rejected'];

function today(): string { return new Date().toISOString().slice(0, 10); }
function monthStart(): string { return `${today().slice(0, 7)}-01`; }

export function TopicRadarPanel() {
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [keyword, setKeyword] = useState('');
  const [mode, setMode] = useState<'rule' | 'ai'>('rule');
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState('');
  const [jobError, setJobError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [angle, setAngle] = useState('');
  const [mergeIds, setMergeIds] = useState<string[]>([]);

  const load = useCallback(async () => {
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    const res = await fetch(`/api/p157/candidates${qs}`);
    const data = await res.json();
    setCandidates(Array.isArray(data.candidates) ? data.candidates : []);
  }, [status]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!jobId || ['done', 'failed', 'cancelled'].includes(jobStatus)) return;
    const timer = setInterval(async () => {
      const data = await fetch(`/api/p15/jobs/${jobId}`).then((r) => r.json());
      const job = data.job;
      if (!job) return;
      setJobStatus(job.status);
      setJobError(job.lastError ?? '');
      if (['done', 'failed', 'cancelled'].includes(job.status)) {
        clearInterval(timer);
        setBusy(false);
        if (job.status === 'done') { setNotice('发现完成'); void load(); }
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [jobId, jobStatus, load]);

  async function discover() {
    setBusy(true); setNotice(''); setJobError('');
    const res = await fetch('/api/p157/discover', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from, to, ...(keyword ? { keyword } : {}), mode }),
    });
    const data = await res.json();
    if (!res.ok) { setBusy(false); setNotice(data.error ?? '创建任务失败'); return; }
    setJobId(data.jobId); setJobStatus(data.status);
    setNotice(data.created ? '任务已创建，后台扫描中' : '同一任务已在队列中');
  }

  async function openDetail(id: string) {
    const data = await fetch(`/api/p157/candidates/${id}`).then((r) => r.json());
    setDetail(data);
    setTitle(data.candidate?.title ?? '');
    setAngle(data.candidate?.angle ?? '');
    setMergeIds([]);
  }

  async function act(id: string, action: string, extra: Record<string, unknown> = {}) {
    const res = await fetch(`/api/p157/candidates/${id}/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, ...extra }),
    });
    const data = await res.json();
    setNotice(res.ok ? `已${STATUS_LABEL[action] ?? action}` : (data.error ?? '操作失败'));
    await load();
    if (detail?.candidate.id === id) await openDetail(id);
  }

  async function merge() {
    if (!detail || mergeIds.length === 0) return;
    const res = await fetch('/api/p157/candidates/merge', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ primaryId: detail.candidate.id, duplicateIds: mergeIds }),
    });
    const data = await res.json();
    setNotice(res.ok ? '已按作者确认合并，原候选可追溯' : (data.error ?? '合并失败'));
    await load();
    await openDetail(detail.candidate.id);
  }

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <section className="card card-tight" style={{ padding: 16, display: 'grid', gap: 10 }}>
        <p className="eyebrow">DISCOVERY / 主动发现</p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'end' }}>
          <label className="small">从 <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="small">到 <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <label className="small">范围/意图（非标题） <input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="可留空：全库" /></label>
          <label className="small">模式
            <select value={mode} onChange={(e) => setMode(e.target.value as 'rule' | 'ai')}>
              <option value="rule">规则发现</option><option value="ai">AI 深度解释</option>
            </select>
          </label>
          <button className="btn" onClick={() => void discover()} disabled={busy || from > to}>{busy ? '后台扫描中…' : '扫描内容资产'}</button>
        </div>
        <p className="small muted">状态：{jobStatus || '未开始'}。覆盖记一笔、知识库、思想资产、草稿/作品与既有选题；模型只提建议，确认前不会成为正式选题。</p>
        {jobError && <p className="small" style={{ color: '#a33' }}>失败原因：{jobError}</p>}
        {notice && <p className="small">{notice}</p>}
      </section>

      <section className="card card-tight" style={{ padding: 14 }}>
        <p className="eyebrow">FILTER / 筛选</p>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-quiet" data-active={!status} onClick={() => setStatus('')}>全部</button>
          {FILTERS.map((s) => (
            <button key={s} className="btn btn-quiet" data-active={status === s} onClick={() => setStatus(s)}>{STATUS_LABEL[s]}</button>
          ))}
        </div>
      </section>

      {candidates.length === 0 && (
        <section className="card card-tight" style={{ padding: 20 }}>
          暂无符合筛选的候选。可能是内容资产尚少，或本轮没有达到质量门槛的发现；不会用泛化标题填满列表。
        </section>
      )}
      <div style={{ display: 'grid', gap: 10 }}>
        {candidates.map((c) => (
          <article key={c.id} className="card card-tight" style={{ padding: 16 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span className="badge">{STATUS_LABEL[c.status] ?? c.status}</span>
              {(c.opportunityTypes ?? []).map((t) => <span key={t} className="badge">{TYPE_LABEL[t] ?? t}</span>)}
              <span className="small muted">素材：{c.materialSufficiency ?? 'unknown'} · {c.sourceRefs?.length ?? 0} 条来源</span>
            </div>
            <h2 style={{ fontSize: 16, margin: '8px 0' }}>{c.title}</h2>
            <p className="small">{c.oneLine || c.why}</p>
            <p className="small muted">{c.discoveryReason || ''}</p>
            <button className="btn btn-quiet" onClick={() => void openDetail(c.id)}>查看证据与操作</button>
          </article>
        ))}
      </div>

      {detail && (
        <section className="card card-tight" style={{ padding: 16 }}>
          <p className="eyebrow">DETAIL / 候选卡</p>
          <label className="small">标题 <input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <label className="small">创作角度（待你确认） <textarea value={angle} onChange={(e) => setAngle(e.target.value)} rows={3} /></label>
          <p className="small">核心问题：{detail.candidate.coreQuestion || '未记录'}</p>
          <p className="small">待补充：{(detail.candidate.gapsJson ?? []).join('；') || '暂无明确缺口'}</p>
          <div style={{ display: 'grid', gap: 4, margin: '8px 0' }}>
            {detail.sources.map((s) => (
              <p key={`${s.sourceType}:${s.sourceId}`} className="small muted">
                {s.sourceType} · {s.sourceId.slice(0, 8)} · {s.relation} · “{s.excerpt}”
              </p>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn-quiet" onClick={() => void act(detail.candidate.id, 'modify', { title, angle })}>保存修改</button>
            <button className="btn btn-quiet" onClick={() => void act(detail.candidate.id, 'accept')}>采用</button>
            <button className="btn btn-quiet" onClick={() => void act(detail.candidate.id, 'snooze')}>暂缓</button>
            <button className="btn btn-quiet" onClick={() => void act(detail.candidate.id, 'reject')}>不采用</button>
            <button className="btn btn-quiet" onClick={() => void act(detail.candidate.id, 'deep_dig')}>深挖此方向</button>
            <button className="btn" onClick={() => void act(detail.candidate.id, 'to_topic')}>转为正式选题</button>
          </div>
          <div style={{ marginTop: 12 }}>
            <p className="eyebrow">MERGE / 合并建议（需你确认）</p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {candidates.filter((c) => c.id !== detail.candidate.id).slice(0, 8).map((c) => (
                <label key={c.id} className="small">
                  <input type="checkbox" checked={mergeIds.includes(c.id)} onChange={(e) => setMergeIds(
                    e.target.checked ? [...mergeIds, c.id] : mergeIds.filter((x) => x !== c.id),
                  )} /> {c.title.slice(0, 24)}
                </label>
              ))}
              <button className="btn btn-quiet" onClick={() => void merge()} disabled={mergeIds.length === 0}>合并所选</button>
            </div>
          </div>
          <p className="small muted" style={{ marginTop: 10 }}>
            转为正式选题后可在 <Link href="/topics">选题库</Link> 查看；写作任务仍需你另行确认，不会自动创建。
          </p>
        </section>
      )}
    </div>
  );
}
