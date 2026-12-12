'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { z } from 'zod';
import { contentFormLabel } from '@/lib/p11/taxonomy';
import { readJsonSafe, describeFailure } from '@/lib/http/read-json-safe';

const HIDE_KEY = 'wengao-p13-carry-hidden-v1';
const STATUS_LABELS: Record<string, string> = {
  draft: '草稿', writing: '写作中', auditing: '审校中', done: '已完成', archived: '已归档',
};

const decisionSchema = z.object({
  candidate: z.object({
    id: z.string(), projectId: z.string(), title: z.string(),
    contentForm: z.string(), workflowStatus: z.string(),
    lastEditedAt: z.string(), blocks: z.array(z.unknown()),
  }),
  action: z.object({
    text: z.string(), basis: z.string(), sourceKind: z.string(), sourceId: z.string(),
  }),
  priorityReason: z.string(),
}).nullable();
const responseSchema = z.object({
  totalTasks: z.number().int().nonnegative(),
  decision: decisionSchema,
});
type Decision = z.infer<typeof decisionSchema>;

function browserLocalDate(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** P13.5：首页只显示一个继续项和一个最小动作；可忽略，不制造待办压力。 */
export function ContinueWritingPanel() {
  const [decision, setDecision] = useState<Decision>(null);
  const [totalTasks, setTotalTasks] = useState(0);
  const [hidden, setHidden] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let alive = true;
    async function load() {
      const res = await fetch('/api/writing-carry', { cache: 'no-store' });
      const result = await readJsonSafe<unknown>(res);
      if (!alive) return;
      setLoading(false);
      if (!result.ok) { setNotice(describeFailure(result)); return; }
      const parsed = responseSchema.safeParse(result.data);
      if (!parsed.success) { setNotice('接力信息格式不正确，已跳过。'); return; }
      setTotalTasks(parsed.data.totalTasks);
      setDecision(parsed.data.decision);
      const value = parsed.data.decision;
      if (!value) return;
      try {
        const raw = window.localStorage.getItem(HIDE_KEY);
        const saved = raw ? JSON.parse(raw) as { id?: unknown; date?: unknown } : null;
        if (saved?.id === value.candidate.id && saved.date === browserLocalDate()) setHidden(true);
      } catch {
        // 本地偏好损坏时忽略即可，不影响接力数据。
      }
    }
    load().catch(() => { if (alive) { setLoading(false); setNotice('暂时读不到写作任务，稍后再试。'); } });
    return () => { alive = false; };
  }, []);

  function dismiss() {
    if (!decision) return;
    window.localStorage.setItem(HIDE_KEY, JSON.stringify({
      id: decision.candidate.id, date: browserLocalDate(),
    }));
    setHidden(true);
  }

  return (
    <div className="card" style={{ marginTop: 12 }}>
      {loading && <p className="small muted">正在找上次写到的地方…</p>}
      {notice && <p className="small muted">{notice}</p>}
      {!loading && !notice && !decision && (
        <>
          <p className="small muted">现在没有进行中的写作任务。想写新的一篇，随时可以开始。</p>
          <p className="small" style={{ marginTop: 8 }}><Link href="/studio/new">新建一个写作任务 →</Link></p>
        </>
      )}
      {!loading && !notice && decision && (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="badge">{contentFormLabel(decision.candidate.contentForm)}</span>
            <span className="badge">{STATUS_LABELS[decision.candidate.workflowStatus] ?? decision.candidate.workflowStatus}</span>
            <span className="small muted">最近编辑 {decision.candidate.lastEditedAt.slice(0, 10)}</span>
          </div>
          <h3 style={{ margin: '10px 0 6px', fontSize: 18 }}>{decision.candidate.title}</h3>
          {hidden ? (
            <p className="small muted">今天先不提醒。需要时可以从项目里打开这篇稿子。</p>
          ) : (
            <>
              <p style={{ margin: '6px 0' }}>
                <span className="badge">下一步 · {decision.action.basis === 'block' ? '来自正文' : decision.action.basis === 'form' ? '来自结构校验' : '来自任务'}</span>
                {' '}{decision.action.text}
              </p>
              <p className="small muted">选择理由：{decision.priorityReason}</p>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 10 }}>
                <Link className="btn btn-primary" href={`/studio/${decision.candidate.projectId}/outputs`}>继续写 →</Link>
                <button type="button" className="btn btn-quiet" onClick={dismiss}>今天先不提醒</button>
              </div>
            </>
          )}
          <p className="small muted" style={{ marginTop: 10 }}>
            <Link href="/tasks">查看全部写作任务（{totalTasks}）→</Link>
          </p>
        </>
      )}
    </div>
  );
}
