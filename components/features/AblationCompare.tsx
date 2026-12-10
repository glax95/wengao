'use client';

import { useMemo, useRef, useState } from 'react';
import { AblationEvaluations } from '@/components/features/AblationEvaluations';
import { diffSentences, markDiff } from '@/components/features/ablation-diff';
import type { ViewEvaluation, ViewExperiment, ViewVersion } from '@/components/features/ablation-view';

type Props = {
  projectId: string;
  experiment: ViewExperiment;
  versions: ViewVersion[];
  evaluations: ViewEvaluation[];
  preference: string;
};

export function AblationCompare({ projectId, experiment, versions, evaluations: initialEvals, preference }: Props) {
  const a = versions.find((v) => v.variant === 'A');
  const b = versions.find((v) => v.variant === 'B');
  const [evaluations, setEvaluations] = useState(initialEvals);
  const [pref, setPref] = useState(preference);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [showOnlyDiff, setShowOnlyDiff] = useState(false);
  const [side, setSide] = useState<'A' | 'B'>('A');
  // 已应用状态来自服务端实验记录，刷新页面后仍保留回滚入口。
  const [appliedVariant, setAppliedVariant] = useState<'A' | 'B' | null>(experiment.appliedVariant);
  const leftRef = useRef<HTMLDivElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);

  const diff = useMemo(() => diffSentences(a?.body ?? '', b?.body ?? ''), [a?.body, b?.body]);

  async function post(action: Record<string, unknown>): Promise<boolean> {
    setBusy(true);
    setNotice('');
    try {
      const res = await fetch(`/api/ablation/${experiment.id}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, ...action }),
      });
      const data = (await res.json()) as { error?: string; evaluations?: ViewEvaluation[]; preference?: { preference: string } };
      if (!res.ok) {
        setNotice(data.error ?? '操作失败');
        return false;
      }
      if (data.evaluations) setEvaluations(data.evaluations);
      if (data.preference) setPref(data.preference.preference);
      return true;
    } catch {
      setNotice('网络异常，请重试');
      return false;
    } finally {
      setBusy(false);
    }
  }

  function syncScroll(from: 'left' | 'right') {
    const src = from === 'left' ? leftRef.current : rightRef.current;
    const dst = from === 'left' ? rightRef.current : leftRef.current;
    if (!src || !dst) return;
    const ratio = src.scrollTop / Math.max(1, src.scrollHeight - src.clientHeight);
    dst.scrollTop = ratio * Math.max(1, dst.scrollHeight - dst.clientHeight);
  }

  const disabled = busy || !a || !b;
  // 降级实验（没有 B 版）仍可记偏好与结论，只禁用需要双版的对照操作。
  const prefDisabled = busy || (!a && !b);

  return (
    <div className="ablation-panel">
      <div className="inst-section-head">
        <span className="inst-k">ABLATION / 规则消融对照</span>
        <h2 className="display-sm" style={{ fontSize: 20 }}>{experiment.hypothesis}</h2>
        <p className="small muted">
          左：原始版本 A（只读）　右：实验版本 B（独立副本）。
          {experiment.multiVariable && ' 检测到其他规则也发生变化，本次结果不可归因于单条规则。'}
        </p>
      </div>

      <div className="ablation-toolbar">
        <button type="button" className="btn btn-quiet" disabled={disabled} onClick={() => post({ action: 'evaluate' })}>
          {busy ? '处理中…' : '生成四维评价'}
        </button>
        <button type="button" className="btn btn-quiet" data-active={showOnlyDiff} onClick={() => setShowOnlyDiff((v) => !v)}>
          只看修改
        </button>
        <button type="button" className="btn btn-quiet" disabled={disabled} onClick={() => setSide(side === 'A' ? 'B' : 'A')}>
          当前主视：{side}（点击切换）
        </button>
        <button type="button" className="btn btn-quiet" disabled={prefDisabled} onClick={() => post({ action: 'preference', variant: 'A' })} data-active={pref === 'keep'}>
          偏好 A
        </button>
        <button type="button" className="btn btn-quiet" disabled={prefDisabled || !b} onClick={() => post({ action: 'preference', variant: 'B' })} data-active={pref === 'drop'}>
          偏好 B
        </button>
      </div>
      {notice && <p className="small" role="status">{notice}</p>}

      <div className="ablation-columns">
        <div className={`ablation-col${side === 'A' ? ' is-primary' : ''}`}>
          <div className="ablation-col-head">A / 原始版本（只读）</div>
          <div className="ablation-body manuscript" ref={leftRef} onScroll={() => syncScroll('left')}>
            {showOnlyDiff ? (
              <p className="small muted">{diff.onlyA.length > 0 ? diff.onlyA.join(' ') : '这一版没有独有内容。'}</p>
            ) : (
              markDiff(a?.body ?? '', diff.onlyA)
            )}
          </div>
        </div>
        <div className={`ablation-col${side === 'B' ? ' is-primary' : ''}`}>
          <div className="ablation-col-head">B / 实验版本（独立副本）</div>
          <div className="ablation-body manuscript" ref={rightRef} onScroll={() => syncScroll('right')}>
            {showOnlyDiff ? (
              <p className="small muted">{diff.onlyB.length > 0 ? diff.onlyB.join(' ') : '这一版没有独有内容。'}</p>
            ) : (
              markDiff(b?.body ?? '', diff.onlyB)
            )}
          </div>
        </div>
      </div>

      <div className="ablation-actions">
        <button
          type="button"
          className="btn"
          disabled={disabled}
          onClick={async () => {
            if (!a || !b) return;
            const ok = await post({
              action: 'apply',
              expectedBody: a.body,
              expectedClaim: a.claim,
              variant: side,
            });
            if (ok) {
              setAppliedVariant(side);
              setNotice('已应用到正文；原文快照已保存，可随时回滚。');
              await post({ action: 'complete', variant: side });
            }
          }}
        >
          把 {side} 应用到正文
        </button>
        <button
          type="button"
          className="btn btn-quiet"
          disabled={busy || !appliedVariant}
          onClick={async () => {
            const current = appliedVariant === 'B' ? b : a;
            if (!current) return;
            const ok = await post({
              action: 'restore',
              expectedBody: current.body,
              expectedClaim: current.claim,
            });
            if (ok) {
              setAppliedVariant(null);
              setNotice('已回滚到原始版本。');
            }
          }}
        >
          回滚到原始版本
        </button>
        <a className="btn btn-quiet" href={`/api/ablation/${experiment.id}/export?projectId=${projectId}`}>
          导出实验数据
        </a>
      </div>

      <AblationEvaluations evaluations={evaluations} />
    </div>
  );
}
