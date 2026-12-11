import 'server-only';
import { createHash } from 'node:crypto';
import {
  getOperation,
  settleOperation,
  startOperation,
  type StartOutcome,
} from '@/lib/repo/idempotency';

/**
 * P8.3 聊天幂等判定（纯服务端逻辑，route 与回归共用）。
 * 请求摘要覆盖 projectId + 文本 + 恢复来源，保证「同 key 不同内容」必冲突。
 */

export const CHAT_OPERATION = 'chat';

export function chatRequestHash(input: {
  projectId: string;
  text: string;
  resumeFromUserMessageId?: string | undefined;
}): string {
  return createHash('sha256').update(JSON.stringify({
    projectId: input.projectId,
    text: input.text,
    resumeFromUserMessageId: input.resumeFromUserMessageId ?? null,
  })).digest('hex');
}

export type ChatIdemResult =
  | { decision: 'proceed'; outcome: StartOutcome; hash: string }
  | { decision: 'replay'; status: string; taskId: string | null; messageIds: string[]; hash: string }
  | { decision: 'in_progress'; taskId: string | null; hash: string }
  | { decision: 'conflict'; hash: string };

/** 一次聊天提交前调用：决定是首次执行、重放原结果、等待中还是内容冲突。 */
export async function beginChatOperation(input: {
  ownerId: string;
  projectId: string;
  text: string;
  key: string;
  resumeFromUserMessageId?: string | undefined;
}): Promise<ChatIdemResult> {
  const hash = chatRequestHash({
    projectId: input.projectId,
    text: input.text,
    resumeFromUserMessageId: input.resumeFromUserMessageId,
  });
  const outcome = await startOperation({
    ownerId: input.ownerId,
    operation: CHAT_OPERATION,
    key: input.key,
    requestHash: hash,
  });
  if (outcome.state === 'started') return { decision: 'proceed', outcome, hash };
  if (outcome.state === 'conflict') return { decision: 'conflict', hash };

  const record = outcome.record;
  if (record.status === 'in_progress') {
    return { decision: 'in_progress', taskId: record.taskId, hash };
  }
  const refs = record.resultRef as { messageIds?: unknown } | null;
  const messageIds = Array.isArray(refs?.messageIds)
    ? refs.messageIds.filter((id): id is string => typeof id === 'string')
    : [];
  return { decision: 'replay', status: record.status, taskId: record.taskId, messageIds, hash };
}

/** 一轮执行完成后结算：把消息 id 与任务 id 记进结果引用，供重复请求原样重放。 */
export async function finishChatOperation(input: {
  id: string;
  status: 'done' | 'failed' | 'cancelled';
  taskId: string | null;
  messageIds: string[];
  error?: string;
}): Promise<void> {
  await settleOperation({
    id: input.id,
    status: input.status,
    resultRef: { taskId: input.taskId, messageIds: input.messageIds },
    ...(input.error !== undefined ? { error: input.error } : {}),
  });
}

/** 供路由读取原操作的归档结果（重放时按 id 取消息）。 */
export { getOperation };
