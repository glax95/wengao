'use client';

import { useState } from 'react';
import { usePathname } from 'next/navigation';
import { SOURCE_LABELS } from '@/lib/agent/types';
import { confirmIdeaAction } from '@/app/studio/actions';
import type { ViewIdea, ViewMessage } from '@/components/features/workbench-view';

function sourceLabel(source: string): string {
  return SOURCE_LABELS[source as keyof typeof SOURCE_LABELS] ?? source;
}

/** 确认关联的摘要：confirmedRef 指向被确认的 AI 消息时显示其内容， Author 就地确认自身则显示可读文案。 */
function confirmationLabel(idea: ViewIdea, messages: ViewMessage[]): string {
  if (!idea.confirmedRef || idea.confirmedRef === idea.id) return '作者已确认这条观点';
  const target = messages.find((m) => m.id === idea.confirmedRef);
  if (!target) return '作者已确认（关联消息不在本页）';
  return `确认了：${target.content.slice(0, 40)}${target.content.length > 40 ? '…' : ''}`;
}

/** 素材出处与反证：四类来源分标签，知识库/外部资料带出处，不与原话混。 */
function IdeaProvenance({ idea, messages }: { idea: ViewIdea; messages: ViewMessage[] }) {
  const confirmed = idea.source === 'confirmed';
  const sourced = idea.source === 'knowledge' || idea.source === 'external';
  // 就地确认的卡也有原出处与支撑，一并保留；确认关联另起一行，不伪装成作者原话的来源。
  const hasProvenance =
    sourced || confirmed || Boolean(idea.sourceRef) || Boolean(idea.supports) || Boolean(idea.counter);
  if (!hasProvenance) return null;
  return (
    <div style={{ marginTop: 6, display: 'grid', gap: 3 }}>
      {idea.sourceRef && (
        <span className="tiny muted">出处：{idea.sourceRef}</span>
      )}
      {idea.supports && (
        <span className="tiny muted">支撑：{idea.supports.slice(0, 40)}</span>
      )}
      {confirmed && (
        <span className="tiny muted">确认关联：{confirmationLabel(idea, messages)}</span>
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

/** P7 六类思想对象；旧卡 objectType 为 null，只显示来源与状态，不猜类别。 */
const OBJECT_TYPE_LABELS: Record<string, string> = {
  claim: '核心观点',
  experience: '用户经历',
  evidence: '支持论据',
  counter: '反面观点',
  fact: '待验证事实',
  preference: '作者偏好',
};

const STATUS_LABELS: Record<string, string> = {
  pending: '待确认',
  confirmed: '已确认',
  excluded: '已排除',
};

export function WorkPanel({
  ideas,
  messages,
}: {
  ideas: ViewIdea[];
  messages: ViewMessage[];
}) {
  const [tab, setTab] = useState<Tab>('ideas');
  const pathname = usePathname();
  const projectId = pathname.split('/')[2] ?? '';
  const returnTo = pathname || `/studio/${projectId}/workbench`;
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
            ideas.map((idea) => {
              const status = idea.status || 'pending';
              const statusClass = status === 'confirmed' ? 'badge-pass' : status === 'excluded' ? 'badge-fail' : '';
              const statusSymbol = status === 'confirmed' ? '☑' : status === 'excluded' ? '☒' : '□';
              return (
                <article
                  key={idea.id}
                  className="card card-tight"
                  style={status === 'excluded' ? { opacity: 0.62 } : undefined}
                >
                  <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
                    <span className="badge badge-pass" style={{ fontSize: 10 }}>
                      {TAG_LABELS[idea.tag] ?? idea.tag}
                    </span>
                    <span className="tiny muted">{sourceLabel(idea.source)}</span>
                    {idea.objectType && (
                      <span className="badge" style={{ fontSize: 10 }}>
                        {OBJECT_TYPE_LABELS[idea.objectType] ?? idea.objectType}
                      </span>
                    )}
                    <span className={`badge ${statusClass}`} style={{ fontSize: 10 }}>
                      {statusSymbol} {STATUS_LABELS[status] ?? status}
                    </span>
                  </div>
                  <p className="small" style={{ marginTop: 8, whiteSpace: 'pre-wrap', lineHeight: 1.7 }}>
                    {idea.content}
                  </p>
                  <IdeaProvenance idea={idea} messages={messages} />
                  {/* 就地确认：三个都是次级按钮，一屏仍只有对话发送一个主按钮。 */}
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
                    <form action={confirmIdeaAction.bind(null, projectId, idea.id, 'confirm')}>
                      <input type="hidden" name="returnTo" value={returnTo} />
                      <button type="submit" className="btn btn-quiet" style={{ padding: '3px 8px', fontSize: 11 }}>
                        确认
                      </button>
                    </form>
                    <form action={confirmIdeaAction.bind(null, projectId, idea.id, 'exclude')}>
                      <input type="hidden" name="returnTo" value={returnTo} />
                      <button type="submit" className="btn btn-quiet" style={{ padding: '3px 8px', fontSize: 11 }}>
                        排除
                      </button>
                    </form>
                    <form
                      action={confirmIdeaAction.bind(null, projectId, idea.id, 'setType')}
                      style={{ display: 'flex', gap: 4, alignItems: 'center' }}
                    >
                      <input type="hidden" name="returnTo" value={returnTo} />
                      <select
                        name="objectType"
                        className="input"
                        defaultValue={idea.objectType ?? 'claim'}
                        aria-label={`为「${idea.content.slice(0, 12)}」标注类别`}
                        style={{ padding: '2px 6px', fontSize: 11, maxWidth: 132 }}
                      >
                        {Object.entries(OBJECT_TYPE_LABELS).map(([value, label]) => (
                          <option key={value} value={value}>{label}</option>
                        ))}
                      </select>
                      <button type="submit" className="btn btn-quiet" style={{ padding: '3px 8px', fontSize: 11 }}>
                        标类别
                      </button>
                    </form>
                  </div>
                </article>
              );
            })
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
