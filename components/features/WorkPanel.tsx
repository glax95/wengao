'use client';

import { useState } from 'react';
import { SOURCE_LABELS } from '@/lib/agent/types';
import type { ViewIdea, ViewMessage } from '@/components/features/workbench-view';

function sourceLabel(source: string): string {
  return SOURCE_LABELS[source as keyof typeof SOURCE_LABELS] ?? source;
}

/** 素材出处与反证：四类来源分标签，知识库/外部资料带出处，不与原话混。 */
function IdeaProvenance({ idea }: { idea: ViewIdea }) {
  const sourced = idea.source === 'knowledge' || idea.source === 'external';
  if (!sourced && !idea.counter) return null;
  return (
    <div style={{ marginTop: 6, display: 'grid', gap: 3 }}>
      {idea.sourceRef && (
        <span className="tiny muted">出处：{idea.sourceRef}</span>
      )}
      {idea.supports && (
        <span className="tiny muted">支撑：{idea.supports.slice(0, 40)}</span>
      )}
      {idea.counter && (
        <span className="tiny" style={{ color: 'var(--inst-coral)' }}>反证：{idea.counter}</span>
      )}
    </div>
  );
}

/**
 * 动态工作区（P1）：右侧不是固定表单，而是按对话进展切换的三个读数——
 * 观点卡 / 草稿建议 / 审查状态。四类来源（作者原话/知识库/外部/AI）分标签展示，
 * 不混写成一种「材料」。
 */

type Tab = 'ideas' | 'drafts' | 'review';

const TAG_LABELS: Record<string, string> = {
  scene: '场景',
  mechanism: '机制',
  evidence: '证据',
  boundary: '边界',
  misconception: '误区',
  action: '动作',
  reader: '读者',
  structure: '结构',
};

export function WorkPanel({
  ideas,
  messages,
}: {
  ideas: ViewIdea[];
  messages: ViewMessage[];
}) {
  const [tab, setTab] = useState<Tab>('ideas');
  // 草稿以「写作编辑产出且带非空 trace」为准；降级说明 trace 为空，不会被当草稿。
  const drafts = messages.filter(
    (m) => m.agentRole === 'writing-editor' && m.trace.length > 0,
  );
  const reviews = messages.filter((m) => m.agentRole === 'critical-editor');
  const lastReview = reviews[reviews.length - 1];

  const tabs: Array<{ id: Tab; label: string; count: number }> = [
    { id: 'ideas', label: '观点', count: ideas.length },
    { id: 'drafts', label: '草稿', count: drafts.length },
    { id: 'review', label: '审查', count: reviews.length },
  ];

  return (
    <section style={{ display: 'grid', gap: 12 }}>
      <div className="inst-panel" style={{ padding: '12px 14px' }}>
        <span className="inst-k">WORKSPACE / 动态工作区</span>
        <nav style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap' }} aria-label="工作区切换">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              className="btn btn-quiet"
              data-active={tab === item.id}
              aria-pressed={tab === item.id}
              onClick={() => setTab(item.id)}
              style={{ padding: '4px 10px', fontFamily: 'var(--font-mono)' }}
            >
              {item.label} <span className="muted">{item.count}</span>
            </button>
          ))}
        </nav>
      </div>

      {tab === 'ideas' && (
        <div style={{ display: 'grid', gap: 8 }}>
          {ideas.length === 0 ? (
            <p className="small muted">还没有观点卡。在左边对话里说出想法，思想教练会自动记下来。</p>
          ) : (
            ideas.map((idea) => (
              <article key={idea.id} className="card card-tight">
                <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
                  <span className="badge badge-pass" style={{ fontSize: 10 }}>
                    {TAG_LABELS[idea.tag] ?? idea.tag}
                  </span>
                  <span className="tiny muted">{sourceLabel(idea.source)}</span>
                </div>
                <p className="small" style={{ marginTop: 8, whiteSpace: 'pre-wrap', lineHeight: 1.7 }}>
                  {idea.content}
                </p>
                <IdeaProvenance idea={idea} />
              </article>
            ))
          )}
        </div>
      )}

      {tab === 'drafts' && (
        <div style={{ display: 'grid', gap: 8 }}>
          {drafts.length === 0 ? (
            <p className="small muted">还没有草稿。观点够了再说「按素材起草一段」，写作编辑会给可溯源的段落。</p>
          ) : (
            drafts.map((draft) => (
              <article key={draft.id} className="card card-tight">
                <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
                  <span className="badge badge-warn" style={{ fontSize: 10 }}>AI 生成</span>
                  <span className="tiny muted">依据 {draft.trace.length} 条</span>
                </div>
                <p className="small" style={{ marginTop: 8, whiteSpace: 'pre-wrap', lineHeight: 1.7 }}>
                  {draft.content}
                </p>
                <p className="tiny muted" style={{ marginTop: 8 }}>
                  草稿只作建议，写入正文请到写作页逐段采纳。
                </p>
              </article>
            ))
          )}
        </div>
      )}

      {tab === 'review' && (
        <div className="inst-panel" style={{ padding: '14px' }}>
          <span className="inst-k">CRITIC / 审查状态</span>
          {lastReview ? (
            <>
              <p className="small" style={{ marginTop: 10, whiteSpace: 'pre-wrap', lineHeight: 1.75 }}>
                {lastReview.content}
              </p>
              <p className="tiny muted" style={{ marginTop: 10 }}>
                逐条判定与作者签字请到审校页完成；这里只报问题，不给总分。
              </p>
            </>
          ) : (
            <p className="small muted" style={{ marginTop: 10 }}>
              还没有审查。写完章节后说「审查一下问题」，批判编辑会逐章挑错。
            </p>
          )}
        </div>
      )}
    </section>
  );
}
