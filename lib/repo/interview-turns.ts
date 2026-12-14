import 'server-only';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  interviewTurnResults,
  type InterviewTurnResultRow,
} from '@/lib/db/schema';

/**
 * P14.6 采访轮次结果缓存：以 turnId 为唯一键，重试直接复用同一结果。
 *
 * 纪律：
 * - 只按 owner + turnId 读取，绝不返回其他作者的结果；
 * - 写入用数据库唯一约束 + onConflictDoNothing，重复请求不会重复生成问题/重复扣费；
 * - 同 turnId 但 owner / project / action 不同一律拒绝，不改写原记录；
 * - 只存最终结果（不存 running 中间态），因此不存在永久 running。
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class TurnResultConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TurnResultConflictError';
  }
}

/** 仅当前 owner 可读；不存在或属于别人都返回 null，不泄露别人的轮次信息。 */
export async function getTurnResult(ownerId: string, turnId: string): Promise<InterviewTurnResultRow | null> {
  if (!UUID_RE.test(turnId)) throw new TurnResultConflictError('请求标识不合法');
  const [row] = await db.select().from(interviewTurnResults)
    .where(and(
      eq(interviewTurnResults.ownerId, ownerId),
      eq(interviewTurnResults.turnId, turnId),
    ))
    .limit(1);
  return row ?? null;
}

/** 写入最终结果；冲突时校验是否是同一 owner/project/action 的合法重放。 */
export async function saveTurnResult(input: {
  turnId: string;
  ownerId: string;
  projectId: string;
  sessionId: string | null;
  action: string;
  result: Record<string, unknown>;
}): Promise<{ replay: boolean; row: InterviewTurnResultRow }> {
  if (!UUID_RE.test(input.turnId)) throw new TurnResultConflictError('请求标识不合法');
  const inserted = await db.insert(interviewTurnResults).values({
    turnId: input.turnId,
    ownerId: input.ownerId,
    projectId: input.projectId,
    sessionId: input.sessionId,
    action: input.action,
    result: input.result,
  }).onConflictDoNothing().returning();
  if (inserted.length > 0) return { replay: false, row: inserted[0]! };

  const [existing] = await db.select().from(interviewTurnResults)
    .where(eq(interviewTurnResults.turnId, input.turnId)).limit(1);
  if (!existing) throw new TurnResultConflictError('轮次记录暂时不可读，请重试');
  if (existing.ownerId !== input.ownerId) throw new TurnResultConflictError('这个请求标识已被其他作者使用');
  if (existing.projectId !== input.projectId || existing.action !== input.action) {
    throw new TurnResultConflictError('这个请求标识已用于另一项操作，请重新发送');
  }
  return { replay: true, row: existing };
}
