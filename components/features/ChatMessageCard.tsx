import { AGENT_ROLE_LABELS, SOURCE_LABELS, type AgentRole } from '@/lib/agent/types';
import type { ViewMessage } from '@/components/features/workbench-view';
import { SpeakButton } from '@/components/features/Speech';

/** 单条群聊消息：角色名、来源标签与 trace 计数分列，作者可核对这句话属于谁。 */
export function ChatMessageCard({ message }: { message: ViewMessage }) {
  const label = (() => {
    if (message.role === 'user') return '我';
    if (message.role === 'system') return '系统';
    const role = message.agentRole as AgentRole | null;
    return role ? (AGENT_ROLE_LABELS[role] ?? role) : '助手';
  })();

  const border =
    message.role === 'user'
      ? '2px solid var(--inst-green)'
      : message.role === 'system'
        ? '2px solid var(--inst-amber)'
        : '2px solid var(--inst-line)';

  return (
    <article className="inst-panel" style={{ padding: '12px 14px', borderLeft: border }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <strong style={{ fontFamily: 'var(--font-mono)', color: 'var(--inst-green)' }}>{label}</strong>
        {message.role !== 'user' && (
          <span className="badge badge-warn" style={{ fontSize: 11 }}>
            {SOURCE_LABELS[message.source as keyof typeof SOURCE_LABELS] ?? message.source}
          </span>
        )}
        {message.trace.length > 0 && <span className="tiny muted">依据 {message.trace.length} 条</span>}
      </div>
      <p className="small" style={{ marginTop: 8, whiteSpace: 'pre-wrap', lineHeight: 1.75 }}>
        {message.content}
      </p>
      {message.content.trim() && (
        <div style={{ marginTop: 8 }}>
          <SpeakButton text={message.content} />
        </div>
      )}
    </article>
  );
}
