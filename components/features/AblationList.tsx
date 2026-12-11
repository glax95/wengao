'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { experimentStatus } from '@/components/features/ablation-view';

type ExperimentItem = {
  id: string;
  ruleId: string;
  status: string;
  multiVariable: boolean;
  decidedVariant: string;
  createdAt: string;
};

type Props = {
  projectId: string;
  rules: Array<{ id: string; name: string }>;
  chapters: Array<{ id: string; label: string }>;
  /** P6.1：可选关联作品；传播指标只取这一件，不混入同项目其它作品 */
  works: Array<{ id: string; title: string }>;
  experiments: ExperimentItem[];
};

export function AblationList({ projectId, rules, chapters, works, experiments }: Props) {
  const router = useRouter();
  const [ruleId, setRuleId] = useState(rules[0]?.id ?? '');
  const [chapterId, setChapterId] = useState(chapters[0]?.id ?? '');
  const [workId, setWorkId] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  async function start() {
    if (!ruleId || !chapterId) {
      setNotice('先有一章正文和一条启用规则，才能做实验');
      return;
    }
    setBusy(true);
    setNotice('');
    try {
      const res = await fetch('/api/ablation', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, ruleId, chapterId, ...(workId ? { workId } : {}) }),
      });
      const data = (await res.json()) as { experimentId?: string; error?: string; reason?: string; degraded?: boolean };
      if (!res.ok || !data.experimentId) {
        setNotice(data.error ?? '实验创建失败');
        return;
      }
      if (data.degraded) {
        setNotice(`${data.reason ?? '对照版本未生成'}；实验与原稿快照已保存。`);
      }
      router.push(`/studio/${projectId}/ablation/${data.experimentId}`);
    } catch {
      setNotice('网络异常，请重试');
    } finally {
      setBusy(false);
    }
  }

  const ruleName = (id: string) => rules.find((r) => r.id === id)?.name ?? id;

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div className="ablation-start">
        <div className="inst-section-head">
          <span className="inst-k">NEW / 开始一次实验</span>
        </div>
        <label className="small">
          选择章节
          <select value={chapterId} onChange={(e) => setChapterId(e.target.value)} disabled={chapters.length === 0}>
            {chapters.length === 0 && <option value="">还没有写了正文的章节</option>}
            {chapters.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </label>
        <label className="small">
          关闭哪条规则
          <select value={ruleId} onChange={(e) => setRuleId(e.target.value)} disabled={rules.length === 0}>
            {rules.length === 0 && <option value="">没有启用的规则</option>}
            {rules.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </label>
        <label className="small">
          关联作品（可选，用于传播效果）
          <select value={workId} onChange={(e) => setWorkId(e.target.value)} disabled={works.length === 0}>
            <option value="">不关联，暂不评价传播效果</option>
            {works.map((w) => <option key={w.id} value={w.id}>{w.title}</option>)}
          </select>
        </label>
        <button type="button" className="btn" onClick={start} disabled={busy || chapters.length === 0 || rules.length === 0}>
          {busy ? '生成中…' : '生成对照版本'}
        </button>
        {notice && <p className="small" role="status">{notice}</p>}
      </div>

      <div>
        <div className="inst-section-head">
          <span className="inst-k">HISTORY / 历史实验</span>
        </div>
        {experiments.length === 0 ? (
          <p className="small muted">还没做过实验。选一章正文和一条规则，开始第一次对照。</p>
        ) : (
          <div className="ablation-history">
            {experiments.map((e) => {
              const status = experimentStatus(e.status);
              return (
                <Link key={e.id} href={`/studio/${projectId}/ablation/${e.id}`} className="ablation-history-row">
                  <span className="mono">{e.createdAt.slice(0, 10)}</span>
                  <span>{ruleName(e.ruleId)}</span>
                  <span className="tiny muted" title={status.hint}>
                    {status.label}
                    {e.multiVariable ? ' · 多变量不可归因' : ` · 偏好 ${e.decidedVariant || '未选'}`}
                  </span>
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
