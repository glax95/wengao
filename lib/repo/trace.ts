import 'server-only';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  agentHandoffs,
  agentTasks,
  ideaCards,
  llmCalls,
  messages,
  writingContextSnapshots,
} from '@/lib/db/schema';

/**
 * P8.10：按 turnId 还原一次逻辑操作的全链路。
 * 只返回 id 与安全元数据（状态/角色/用途/次数/类别），绝不返回消息正文、完整 Prompt、
 * API Key、Cookie 或数据库凭据；全部按 ownerId 隔离，跨 owner 查不到。
 */
export type TurnTrace = {
  turnId: string;
  messages: Array<{ id: string; role: string; source: string; agentRole: string | null }>;
  tasks: Array<{ id: string; agentRole: string; status: string; errorKind: string | null }>;
  snapshots: Array<{ id: string; stage: string; contextHash: string }>;
  handoffs: Array<{ id: string; fromRole: string; toRole: string; intent: string }>;
  llmCalls: Array<{ id: string; purpose: string; provider: string; model: string; status: string; attempts: number; errorKind: string | null }>;
  ideas: Array<{ id: string; source: string; objectType: string | null; status: string }>;
};

/**
 * 按 turnId 与 ownerId 只读还原一次逻辑操作的六段链路，返回 TurnTrace（仅 id 与安全元数据）。
 */
export async function traceByTurnId(ownerId: string, turnId: string): Promise<TurnTrace> {
  const [
    messageRows,
    taskRows,
    snapshotRows,
    handoffRows,
    callRows,
    ideaRows,
  ] = await Promise.all([
    db.select({
      id: messages.id,
      role: messages.role,
      source: messages.source,
      agentRole: messages.agentRole,
    }).from(messages).where(and(eq(messages.ownerId, ownerId), eq(messages.turnId, turnId))),
    db.select({
      id: agentTasks.id,
      agentRole: agentTasks.agentRole,
      status: agentTasks.status,
      errorKind: agentTasks.errorKind,
    }).from(agentTasks).where(and(eq(agentTasks.ownerId, ownerId), eq(agentTasks.turnId, turnId))),
    db.select({
      id: writingContextSnapshots.id,
      stage: writingContextSnapshots.stage,
      contextHash: writingContextSnapshots.contextHash,
    }).from(writingContextSnapshots).where(and(eq(writingContextSnapshots.ownerId, ownerId), eq(writingContextSnapshots.turnId, turnId))),
    db.select({
      id: agentHandoffs.id,
      fromRole: agentHandoffs.fromRole,
      toRole: agentHandoffs.toRole,
      intent: agentHandoffs.intent,
    }).from(agentHandoffs).where(and(eq(agentHandoffs.ownerId, ownerId), eq(agentHandoffs.turnId, turnId))),
    db.select({
      id: llmCalls.id,
      purpose: llmCalls.purpose,
      provider: llmCalls.provider,
      model: llmCalls.model,
      status: llmCalls.status,
      attempts: llmCalls.attempt,
      errorKind: llmCalls.errorKind,
    }).from(llmCalls).where(and(eq(llmCalls.ownerId, ownerId), eq(llmCalls.turnId, turnId))),
    db.select({
      id: ideaCards.id,
      source: ideaCards.source,
      objectType: ideaCards.objectType,
      status: ideaCards.status,
    }).from(ideaCards).where(and(eq(ideaCards.ownerId, ownerId), eq(ideaCards.turnId, turnId))),
  ]);

  return {
    turnId,
    messages: messageRows,
    tasks: taskRows.map((r) => ({ ...r, agentRole: r.agentRole })),
    snapshots: snapshotRows,
    handoffs: handoffRows,
    llmCalls: callRows,
    ideas: ideaRows.map((r) => ({ ...r, objectType: r.objectType })),
  };
}
