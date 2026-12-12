import 'server-only';
import { appendHandoff } from '@/lib/repo/agent-context';
import type { AgentRole } from '@/lib/agent/types';
import type { WritingContext } from '@/lib/agent/writing-context';

/**
 * P6-2 角色间结构化交接（规格 3.3）。
 * 复用现有 roles/intents/orchestrator 与 agent_tasks，不新增第 7 角色。
 * 交接只读前序、不改写历史；L0 早退路径不产生交接记录。
 */

export type AgentHandoff = {
  fromRole: AgentRole;
  toRole: AgentRole;
  intent: string;
  corePoints: string[];
  structure: string[];
  evidence: string[];
  counter: string[];
  openQuestions: string[];
  draft: string;
  reviewFindings: string[];
  needsConfirmation: boolean;
};

/** 从统一写作上下文抽取交接要点，都是确定性的，不调用模型。 */
export function handoffFromContext(input: {
  fromRole: AgentRole;
  toRole: AgentRole;
  intent: string;
  context: WritingContext;
  draft?: string;
  reviewFindings?: string[];
  needsConfirmation?: boolean;
}): AgentHandoff {
  const { context } = input;
  return {
    fromRole: input.fromRole,
    toRole: input.toRole,
    intent: input.intent,
    // 以作者素材卡（corePoints）为准；确认信号是同一批观点的佐证，不重复列入。
    corePoints: context.corePoints.map((s) => s.value).slice(0, 8),
    structure: context.structure.map((c) => `第${c.chapterIdx}章 ${c.title}：${c.claim}`).slice(0, 8),
    evidence: context.materials.map((s) => s.value).slice(0, 8),
    counter: context.counterEvidence.map((s) => s.value).slice(0, 5),
    openQuestions: context.openQuestions.map((s) => s.value).slice(0, 5),
    draft: input.draft ?? '',
    reviewFindings: input.reviewFindings ?? [],
    needsConfirmation: input.needsConfirmation ?? false,
  };
}

/** 落一条交接；payload 只存要点，不含完整 Prompt 或明文 Key。 */
export async function persistHandoff(input: {
  ownerId: string;
  projectId: string;
  taskId: string;
  handoff: AgentHandoff;
  /** P8.10：本交接归属的逻辑轮次，供 turnId 全链路联查 */
  turnId?: string | undefined;
}) {
  return appendHandoff({
    ownerId: input.ownerId,
    projectId: input.projectId,
    taskId: input.taskId,
    fromRole: input.handoff.fromRole,
    toRole: input.handoff.toRole,
    intent: input.handoff.intent,
    payload: input.handoff as unknown as Record<string, unknown>,
    turnId: input.turnId ?? null,
  });
}
