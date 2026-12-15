'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { describeFailure, readJsonSafe } from '@/lib/http/read-json-safe';

type Candidate = {
  id: string;
  materialKind: string;
  quote: string;
  content: string;
  questionId: string | null;
  sessionId: string | null;
  status: string;
};

type InterviewState = {
  active: { id: string; status: string; currentQuestionId: string | null } | null;
  questions: Array<{ id: string; text: string; status: string; gapType: string }>;
  latest: { id: string; status: string } | null;
  counts: { asked: number; answered: number; skipped: number; confirmed: number; pending: number; rejected: number };
  gaps: string[];
  summary: { id: string; version: number; status: string; modelStatus: string; payloadJson: Record<string, unknown> } | null;
};

type Prep = {
  topic: { title: string; coreQuestion: string; coreAngle: string } | null;
  confirmedMaterials: Array<{ value: string; sourceId: string }>;
  rawAnswers: Array<{ value: string; sourceId: string }>;
  pendingMaterials: Array<{ value: string; sourceId: string }>;
  summary: { version: number; status: string; payload: Record<string, unknown> } | null;
  gaps: string[];
  tasks: Array<{ id: string; title: string; workflowStatus: string }>;
};

/**
 * P16 §12：Topic 详情里的素材采访区域。
 * 所有数字来自数据库真实状态；原始回答与 AI 提炼分开展示；创建写作任务必须作者点击。
 */
export function TopicInterviewSection({
  topicId,
  projectId,
  title,
  evidenceGaps,
}: {
  topicId: string;
  projectId: string;
  title: string;
  evidenceGaps: string[];
}) {
  const [state, setState] = useState<InterviewState | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [prep, setPrep] = useState<Prep | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Record<string, string>>({});

  const loadState = useCallback(async () => {
    if (!projectId) return;
    const res = await fetch(`/api/topics/${topicId}/interview?projectId=${encodeURIComponent(projectId)}`, { cache: 'no-store' });
    const result = await readJsonSafe<InterviewState & { error?: string }>(res);
    if (!result.ok) { setNotice(describeFailure(result)); return; }
    if (result.data.error) { setNotice(result.data.error); return; }
    setState(result.data);
  }, [topicId, projectId]);

  useEffect(() => { void loadState(); }, [loadState]);

  async function loadCandidates() {
    const res = await fetch(`/api/topics/${topicId}/materials?projectId=${encodeURIComponent(projectId)}&status=pending`, { cache: 'no-store' });
    const result = await readJsonSafe<{ candidates?: Candidate[]; error?: string }>(res);
    if (result.ok && !result.data.error) setCandidates(result.data.candidates ?? []);
    else setNotice(result.ok ? result.data.error ?? '读取候选失败' : describeFailure(result));
  }

  async function loadPrep() {
    const res = await fetch(`/api/topics/${topicId}/writing-prep?projectId=${encodeURIComponent(projectId)}`, { cache: 'no-store' });
    const result = await readJsonSafe<Prep & { error?: string }>(res);
    if (!result.ok) { setNotice(describeFailure(result)); return; }
    if (result.data.error) { setNotice(result.data.error); return; }
    setPrep(result.data);
  }

  async function action(next: 'start' | 'continue' | 'pause' | 'resume' | 'summarize' | 'end') {
    setBusy(true);
    setNotice('');
    try {
      const res = await fetch(`/api/topics/${topicId}/interview`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, action: next }),
      });
      const result = await readJsonSafe<{ error?: string; text?: string }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      if (result.data.error) { setNotice(result.data.error); return; }
      setNotice(result.data.text || '已更新采访状态');
      await loadState();
    } finally { setBusy(false); }
  }

  async function decide(candidate: Candidate, decision: 'confirmed' | 'rejected') {
    setBusy(true);
    setNotice('');
    try {
      const res = await fetch(`/api/topics/${topicId}/materials`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId,
          candidateId: candidate.id,
          decision,
          ...(decision === 'confirmed' && editing[candidate.id] ? { content: editing[candidate.id] } : {}),
        }),
      });
      const result = await readJsonSafe<{ error?: string; message?: string }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      if (result.data.error) { setNotice(result.data.error); return; }
      setNotice(result.data.message ?? '已处理');
      await Promise.all([loadCandidates(), loadState()]);
    } finally { setBusy(false); }
  }

  async function createTask() {
    setBusy(true);
    setNotice('');
    try {
      const res = await fetch(`/api/topics/${topicId}/tasks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectId,
          title: `${title || '未命名选题'} · 写作任务`,
          contentForm: 'long_form',
          primaryPurpose: 'share',
          channelFamily: 'general',
        }),
      });
      const result = await readJsonSafe<{ error?: string; output?: { id: string } }>(res);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      if (result.data.error) { setNotice(result.data.error); return; }
      setNotice('写作任务已创建，可以进入正式写作流程');
      await loadPrep();
    } finally { setBusy(false); }
  }

  const startLabel = state?.active
    ? '继续采访'
    : state?.latest?.status === 'paused'
      ? '恢复上次采访'
      : '开始素材采访';

  return (
    <section className="card card-tight" style={{ padding: 16, display: 'grid', gap: 10 }}>
      <p className="eyebrow">TOPIC INTERVIEW / 素材采访</p>
      <p className="small muted">
        围绕这个选题逐问逐答。你的原话不会被改写；AI 提炼只有你自己确认后才会成为思想资产。
      </p>
      {!projectId ? (
        <p className="small" style={{ color: 'var(--inst-amber)' }}>还没有可用项目，请先创建一本稿子。</p>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void action(state?.active ? 'continue' : state?.latest?.status === 'paused' ? 'resume' : 'start')}>
              {startLabel}
            </button>
            {state?.active && (
              <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void action('pause')}>暂停</button>
            )}
            <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void action('summarize')}>生成小结</button>
            {state?.active && (
              <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void action('end')}>结束并小结</button>
            )}
            <Link className="btn btn-quiet" href={`/studio/${projectId}/workbench?scopeType=topic&scopeId=${encodeURIComponent(topicId)}`}>
              打开主题采访对话
            </Link>
            <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void loadCandidates()}>查看待确认素材</button>
            <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void loadPrep()}>写作准备</button>
          </div>

          <div className="small" style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
            <span>采访状态：{state?.active?.status ?? state?.latest?.status ?? '未开始'}</span>
            <span>已问 {state?.counts.asked ?? 0}</span>
            <span>已答 {state?.counts.answered ?? 0}</span>
            <span>跳过 {state?.counts.skipped ?? 0}</span>
            <span>已确认素材 {state?.counts.confirmed ?? 0}</span>
            <span>待确认 {state?.counts.pending ?? 0}</span>
          </div>
          {state?.questions?.length ? (
            <details>
              <summary className="small">问题历史</summary>
              <ol className="small muted" style={{ marginTop: 6, paddingLeft: 18 }}>
                {state.questions.map((q) => <li key={q.id}>[{q.status}] {q.gapType}：{q.text}</li>)}
              </ol>
            </details>
          ) : null}
          <p className="tiny muted">
            仍缺：{(state?.gaps ?? evidenceGaps).join('、') || '暂未标注'}。这些是工作状态，不是评分。
          </p>
          {state?.summary && (
            <details>
              <summary className="small">最近采访小结（v{state.summary.version} · {state.summary.status === 'confirmed' ? '作者已确认' : '草稿，作者未确认'}）</summary>
              <pre className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 6 }}>
                {JSON.stringify(state.summary.payloadJson, null, 2).slice(0, 3000)}
              </pre>
            </details>
          )}
        </>
      )}

      {candidates.length > 0 && (
        <div style={{ display: 'grid', gap: 8 }}>
          <p className="eyebrow">PENDING MATERIAL / 待你确认（AI 提炼不是作者观点）</p>
          {candidates.map((c) => (
            <div key={c.id} style={{ borderTop: '1px solid var(--inst-line)', paddingTop: 8, display: 'grid', gap: 6 }}>
              <p className="tiny muted">{c.materialKind} · 候选 {c.id.slice(0, 8)}</p>
              <p className="small"><strong>原话摘录：</strong>{c.quote}</p>
              <label className="field small">
                AI 提炼（可按你的意思修改后确认）
                <textarea
                  className="textarea"
                  rows={2}
                  value={editing[c.id] ?? c.content}
                  onChange={(e) => setEditing((p) => ({ ...p, [c.id]: e.target.value }))}
                />
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void decide(c, 'confirmed')}>确认并沉淀</button>
                <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void decide(c, 'rejected')}>拒绝提炼</button>
              </div>
              <p className="tiny muted">拒绝只改候选状态，你的原始回答仍完整保留。</p>
            </div>
          ))}
        </div>
      )}

      {prep && (
        <div style={{ display: 'grid', gap: 8, borderTop: '1px solid var(--inst-line)', paddingTop: 10 }}>
          <p className="eyebrow">WRITING PREP / 写作准备摘要</p>
          <p className="small"><strong>选题：</strong>{prep.topic?.coreQuestion || prep.topic?.title || '未标注'}</p>
          <p className="small"><strong>已确认素材：</strong>{prep.confirmedMaterials.length} 条；<strong>未确认候选：</strong>{prep.pendingMaterials.length} 条；<strong>作者原话：</strong>{prep.rawAnswers.length} 条</p>
          <p className="tiny muted">待核验：{prep.gaps.join('、') || '暂未标注'}</p>
          {prep.summary && <p className="tiny muted">小结 v{prep.summary.version}（{prep.summary.status === 'confirmed' ? '作者已确认' : 'AI/规则派生，作者未确认'}）</p>}
          {prep.tasks.length > 0 && (
            <p className="small">已有写作任务：{prep.tasks.map((t) => `${t.title}（${t.workflowStatus}）`).join('、')}</p>
          )}
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void createTask()}>
            由我创建写作任务
          </button>
          <p className="tiny muted">只有你点这一下才会创建 P11 写作任务；采访结束不会自动创建。</p>
        </div>
      )}

      {notice && <p className="small" role="status">{notice}</p>}
    </section>
  );
}
