'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';

type Ref = { type: string; id: string; excerpt?: string | undefined };
type Insight = {
  id: string; insightType: string; title: string; summary: string; interpretation: string;
  layer?: string | undefined; evidenceKind?: string | undefined; addedValue?: string | undefined;
  isHypothesis: boolean; authorStatus: string; authorNote?: string | undefined; evidenceRefs: Ref[];
};
type Review = {
  id: string; version: number; status: string; errorKind?: string | undefined; sourceCount?: number | undefined;
  createdAt: string; degraded?: boolean | undefined;
};

const TYPE_LABEL: Record<string, string> = {
  focus: '本期关注', new_idea: '新观点', relation: '思想关联', conflict: '冲突与变化',
  open_question: '待探索问题', opportunity: '创作机会',
};
const STATUS_LABEL: Record<string, string> = {
  unseen: '待你判断', accepted: '已认可', partial: '部分认可', corrected: '已纠正', rejected: '已拒绝',
};

function today(): string { return new Date().toISOString().slice(0, 10); }
function monthStart(): string { return `${today().slice(0, 7)}-01`; }

export function RetrospectivePanel() {
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [mode, setMode] = useState<'rule' | 'ai'>('rule');
  const [force, setForce] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState('');
  const [jobError, setJobError] = useState('');
  const [review, setReview] = useState<Review | null>(null);
  const [insights, setInsights] = useState<Insight[]>([]);
  const [versions, setVersions] = useState<Review[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  const period = `?from=${from}&to=${to}`;
  const loadReview = useCallback(async (version?: number) => {
    const suffix = version ? `${period}&version=${version}` : period;
    const res = await fetch(`/api/p15/review${suffix}`);
    const data = await res.json();
    setReview(data.review?.review ?? null);
    setInsights(data.review?.insights ?? []);
  }, [period]);

  useEffect(() => {
    void loadReview();
    void fetch(`/api/p15/review${period}&versions=1`)
      .then((r) => r.json())
      .then((d) => setVersions(Array.isArray(d.versions) ? d.versions : []))
      .catch(() => setVersions([]));
  }, [loadReview, period]);

  useEffect(() => {
    if (!jobId || ['done', 'failed', 'cancelled'].includes(jobStatus)) return;
    const timer = setInterval(async () => {
      const res = await fetch(`/api/p15/jobs/${jobId}`);
      const data = await res.json();
      const job = data.job;
      if (!job) return;
      setJobStatus(job.status);
      setJobError(job.lastError ?? '');
      if (['done', 'failed', 'cancelled'].includes(job.status)) {
        clearInterval(timer);
        setBusy(false);
        if (job.status === 'done') {
          setNotice('复盘已生成');
          void loadReview();
          void fetch(`/api/p15/review${period}&versions=1`).then((r) => r.json()).then((d) => setVersions(d.versions ?? []));
        }
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [jobId, jobStatus, loadReview, period]);

  async function generate() {
    setBusy(true);
    setNotice('');
    setJobError('');
    const res = await fetch('/api/p15/review', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from, to, mode, force }),
    });
    const data = await res.json();
    if (!res.ok) { setBusy(false); setNotice(data.error ?? '创建任务失败'); return; }
    setJobId(data.jobId);
    setJobStatus(data.status);
    setNotice(data.created ? '任务已创建，后台生成中' : '同一任务已在队列中');
  }

  async function feedback(insight: Insight, verdict: string, note: string) {
    const res = await fetch(`/api/p15/insights/${insight.id}/feedback`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ verdict, note }),
    });
    if (!res.ok) { setNotice('反馈未保存'); return; }
    setNotice('反馈已保存');
    await loadReview(review?.version);
  }

  async function toCandidate(insight: Insight) {
    const refs = insight.evidenceRefs
      .filter((r) => ['daily_entry', 'idea_card', 'topic', 'writing_output', 'knowledge_source'].includes(r.type))
      .slice(0, 10);
    if (refs.length === 0) { setNotice('该洞察没有可用来源，不能生成候选'); return; }
    const res = await fetch('/api/p15/topic-candidates', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...(review ? { reviewId: review.id } : {}),
        sourceRefs: refs,
        title: insight.title,
        why: insight.summary,
        coreAngle: insight.interpretation,
      }),
    });
    const data = await res.json();
    setNotice(res.ok ? '已生成候选，未创建正式选题' : (data.error ?? '生成候选失败'));
  }

  const observations = insights.filter((i) => (i.layer ?? 'observation') === 'observation');
  const interpretations = insights.filter((i) => i.layer === 'interpretation');

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <section className="card card-tight" style={{ padding: 16, display: 'grid', gap: 10 }}>
        <p className="eyebrow">SCOPE / 分析范围</p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'end' }}>
          <label className="small">开始 <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="small">结束 <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <label className="small">模式
            <select value={mode} onChange={(e) => setMode(e.target.value as 'rule' | 'ai')}>
              <option value="rule">基础观察（零模型调用）</option>
              <option value="ai">AI 深度解释（需自备 Key）</option>
            </select>
          </label>
          <label className="small"><input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} /> 忽略缓存重新生成</label>
          <button className="btn" onClick={() => void generate()} disabled={busy || from > to}>
            {busy ? '后台生成中…' : '生成思想复盘'}
          </button>
        </div>
        <p className="small muted">
          任务状态：{jobStatus || '未开始'}。创建后立即返回，浏览器关闭也会由后台 Worker 继续；可在
          {' '}<Link href="/settings">设置</Link> 配置模型 Key。AI 深度解释按量计费，规则观察不调用模型。
        </p>
        {jobError && <p className="small" style={{ color: '#a33' }}>失败原因：{jobError}</p>}
        {notice && <p className="small">{notice}</p>}
      </section>

      {versions.length > 0 && (
        <section className="card card-tight" style={{ padding: 16 }}>
          <p className="eyebrow">HISTORY / 历史版本</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {versions.map((v) => (
              <button key={v.id} className="btn btn-quiet" onClick={() => void loadReview(v.version)}>
                第 {v.version} 版 · {v.status} · {new Date(v.createdAt).toLocaleString('zh-CN')}
              </button>
            ))}
          </div>
        </section>
      )}

      {!review && <section className="card card-tight" style={{ padding: 20 }}>该时间范围还没有思想复盘。来源不足时不会编造洞察。</section>}
      {review && (
        <>
          <section className="card card-tight" style={{ padding: 16 }}>
            <p className="eyebrow">SUMMARY / 本次复盘</p>
            <p className="small">
              第 {review.version} 版 · 状态 {STATUS_LABEL[review.status] ?? review.status} · 覆盖 {review.sourceCount ?? 0} 条来源
              {' · '}{new Date(review.createdAt).toLocaleString('zh-CN')}
            </p>
            {review.status === 'degraded' && <p className="small">本次为降级结果，未调用或未完成 AI 深度解释。</p>}
          </section>

          {observations.length > 0 && (
            <section style={{ display: 'grid', gap: 10 }}>
              <p className="eyebrow">基础观察 / 可验证统计</p>
              {observations.map((i) => <InsightCard key={i.id} insight={i} onFeedback={feedback} onCandidate={toCandidate} />)}
            </section>
          )}
          {interpretations.length > 0 && (
            <section style={{ display: 'grid', gap: 10 }}>
              <p className="eyebrow">AI 深度解释 / 待作者确认</p>
              {interpretations.map((i) => <InsightCard key={i.id} insight={i} onFeedback={feedback} onCandidate={toCandidate} />)}
            </section>
          )}
          {insights.length === 0 && <section className="card card-tight" style={{ padding: 20 }}>本期没有达到可靠门槛的洞察，不填充内容。</section>}
        </>
      )}
    </div>
  );
}

function InsightCard({ insight, onFeedback, onCandidate }: {
  insight: Insight;
  onFeedback: (i: Insight, verdict: string, note: string) => void;
  onCandidate: (i: Insight) => void;
}) {
  const [note, setNote] = useState('');
  return (
    <article className="card card-tight" style={{ padding: 16 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <span className="badge">{TYPE_LABEL[insight.insightType] ?? insight.insightType}</span>
        <span className="badge">{insight.layer === 'interpretation' ? 'AI 解释' : '基础观察'}</span>
        {insight.isHypothesis && <span className="badge">待验证假设</span>}
        <span className="small muted">{STATUS_LABEL[insight.authorStatus] ?? insight.authorStatus}</span>
      </div>
      <h2 style={{ fontSize: 16, margin: '8px 0' }}>{insight.title}</h2>
      <p className="small">{insight.summary}</p>
      {insight.interpretation && <p className="small muted">解释：{insight.interpretation}</p>}
      {insight.addedValue && <p className="small muted">新增判断线索：{insight.addedValue}</p>}
      {insight.authorNote && <p className="small">你的修正：{insight.authorNote}</p>}
      <div style={{ display: 'grid', gap: 4, marginTop: 8 }}>
        <p className="eyebrow">EVIDENCE / 来源</p>
        {insight.evidenceRefs.map((r) => (
          <p key={`${r.type}:${r.id}`} className="small muted">
            {r.type} · {r.id.slice(0, 8)}{r.excerpt ? ` · “${r.excerpt}”` : ''}
          </p>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="可选：写下你的纠正" aria-label="反馈备注" />
        {['accepted', 'partial', 'corrected', 'rejected'].map((v) => (
          <button key={v} className="btn btn-quiet" onClick={() => onFeedback(insight, v, note)}>
            {STATUS_LABEL[v]}
          </button>
        ))}
        <button className="btn btn-quiet" onClick={() => onCandidate(insight)}>生成选题候选</button>
      </div>
    </article>
  );
}
