'use client';

import { useState } from 'react';
import Link from 'next/link';
import type { EditorialIssue } from '@/lib/audit-view';

type Disposition = 'todo' | 'later' | 'ignored';

const DISPOSITION_LABELS: Record<Disposition, string> = {
  todo: '待处理',
  later: '稍后处理',
  ignored: '忽略本次',
};

/**
 * UX-5 审校编辑意见列表。
 *
 * 每条失败项按六段呈现：位置 / 问题 / 为什么重要 / 依据 / 修改建议 / 作者操作。
 * 三态处理标记只存在于本次页面状态，不写库、不改判定——界面明示，避免作者误以为
 * 标记会改变审校结论。原文定位来自纯函数，定位不到就如实说没有。
 */
export function AuditIssueList({
  projectId,
  issues,
  nameOf,
}: {
  projectId: string;
  issues: EditorialIssue[];
  /** 规则来源档位（预置 / 书中 / 自定义），由服务端按规则表算好传入 */
  nameOf: Record<string, string>;
}) {
  const [dispositions, setDispositions] = useState<Record<string, Disposition>>({});
  const failed = issues.filter((issue) => !issue.pass);
  const passed = issues.filter((issue) => issue.pass);

  function setDisposition(id: string, next: Disposition) {
    setDispositions((prev) => ({ ...prev, [id]: prev[id] === next ? 'todo' : next }));
  }

  if (issues.length === 0) {
    return <p className="hint">还没有可显示的审校项。先启用规则并写下章节正文。</p>;
  }

  return (
    <div className="audit-issues">
      <p className="hint audit-local-note">
        下面的「去改 / 稍后 / 忽略」只是这次页面里帮你排序，不写进稿件、也不改变规则判定；判定以保存的审校记录为准。
      </p>

      {failed.length === 0 ? (
        <div className="empty">
          <p className="small muted">没有未通过项。通过项在下面折叠区，可展开核对依据。</p>
        </div>
      ) : (
        <div className="audit-issue-grid">
          {failed.map((issue, index) => {
            const state = dispositions[issue.id] ?? 'todo';
            return (
              <article
                key={`${issue.id}-${index}`}
                className={`card audit-issue${state === 'ignored' ? ' is-dimmed' : ''}`}
                data-state={state}
              >
                <div className="audit-issue-head">
                  <span className="mono tiny muted">{String(index + 1).padStart(2, '0')}</span>
                  <span className="badge badge-fail">□ 未通过</span>
                  <strong className="audit-issue-name">{issue.name}</strong>
                  <span className="tiny muted" style={{ marginLeft: 'auto' }}>
                    {nameOf[issue.id] ?? '规则'}
                  </span>
                </div>

                <dl className="audit-issue-body">
                  <div className="audit-issue-row">
                    <dt>问题位置</dt>
                    <dd>
                      {issue.location ? (
                        <Link href={`/studio/${projectId}/chapter/${issue.location.chapterId}`}>
                          {issue.location.label} ↗
                        </Link>
                      ) : (
                        <span className="muted">未定位到具体章节</span>
                      )}
                    </dd>
                  </div>
                  <div className="audit-issue-row">
                    <dt>发现的问题</dt>
                    <dd>{issue.problem}</dd>
                  </div>
                  <div className="audit-issue-row">
                    <dt>为什么重要</dt>
                    <dd>{issue.why}</dd>
                  </div>
                  <div className="audit-issue-row">
                    <dt>依据</dt>
                    <dd>
                      <span className="tiny audit-basis-tag">{issue.basisLabel}</span>
                      <span>{issue.basis}</span>
                      <span className="tiny muted">来源：{issue.origin}</span>
                    </dd>
                  </div>
                  <div className="audit-issue-row">
                    <dt>修改建议</dt>
                    <dd>
                      {issue.suggestions.length > 0 ? (
                        <ul className="audit-suggestions">
                          {issue.suggestions.map((s, i) => <li key={i}>{s}</li>)}
                        </ul>
                      ) : (
                        <span className="muted">规则未给教练问题，自己按依据改。</span>
                      )}
                    </dd>
                  </div>
                </dl>

                <div className="audit-issue-actions">
                  {issue.location ? (
                    <Link className="btn btn-primary" href={`/studio/${projectId}/chapter/${issue.location.chapterId}`}>
                      去这章修改
                    </Link>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn-quiet"
                    aria-pressed={state === 'later'}
                    onClick={() => setDisposition(issue.id, 'later')}
                  >
                    {state === 'later' ? '✓ 稍后处理' : '稍后处理'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-quiet"
                    aria-pressed={state === 'ignored'}
                    onClick={() => setDisposition(issue.id, 'ignored')}
                  >
                    {state === 'ignored' ? '✓ 忽略本次' : '忽略本次'}
                  </button>
                  {state !== 'todo' ? (
                    <button type="button" className="btn btn-ghost" onClick={() => setDisposition(issue.id, 'todo')}>
                      恢复
                    </button>
                  ) : null}
                  <span className="tiny muted" role="status">{DISPOSITION_LABELS[state]}</span>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {passed.length > 0 ? (
        <details className="card audit-passed">
          <summary className="list-row" style={{ cursor: 'pointer' }}>
            <span className="badge badge-pass">☑ 通过 {passed.length} 条</span>
            <span className="small muted">展开核对每条的依据（通过项不占主视觉）</span>
          </summary>
          <ul className="audit-passed-list">
            {passed.map((issue, index) => (
              <li key={`${issue.id}-${index}`}>
                <strong>{issue.name}</strong>
                <span className="tiny muted">{issue.basisLabel} · {issue.problem}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
