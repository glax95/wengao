import 'server-only';
import { and, eq, lt } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { idempotencyOperations, type IdempotencyOperationRow } from '@/lib/db/schema';

/**
 * P8.3 服务端幂等记录：owner + operation + opKey 唯一（数据库约束，不依赖内存 Map）。
 * 同 key 同摘要 → 复用原状态/结果；同 key 不同摘要 → conflict，绝不复用旧结果；
 * 清理只删幂等记录，不删其关联的消息/任务/审计等业务数据。
 */

export type OperationState = 'in_progress' | 'done' | 'failed' | 'cancelled';

export type StartOutcome =
  | { state: 'started'; record: IdempotencyOperationRow }
  | { state: 'duplicate'; record: IdempotencyOperationRow }
  | { state: 'conflict'; record: IdempotencyOperationRow };

/** 起始一次逻辑操作；并发下靠唯一约束协调，冲突后读回既有行判定。 */
export async function startOperation(input: {
  ownerId: string;
  operation: string;
  key: string;
  requestHash: string;
  taskId?: string | undefined;
}): Promise<StartOutcome> {
  const inserted = await db
    .insert(idempotencyOperations)
    .values({
      ownerId: input.ownerId,
      operation: input.operation,
      opKey: input.key,
      requestHash: input.requestHash,
      status: 'in_progress',
      taskId: input.taskId ?? null,
    })
    .onConflictDoNothing()
    .returning();
  if (inserted[0]) return { state: 'started', record: inserted[0] };

  // 冲突：读回既有记录，用摘要判定是安全复用还是内容冲突。
  const rows = await db
    .select()
    .from(idempotencyOperations)
    .where(
      and(
        eq(idempotencyOperations.ownerId, input.ownerId),
        eq(idempotencyOperations.operation, input.operation),
        eq(idempotencyOperations.opKey, input.key),
      ),
    )
    .limit(1);
  const record = rows[0];
  if (!record) throw new Error('幂等记录冲突但读不到既有行');
  if (record.requestHash !== input.requestHash) return { state: 'conflict', record };
  return { state: 'duplicate', record };
}

/** 关联任务 id（runTurn 建任务后回填）。 */
export async function attachOperationTask(
  id: string,
  taskId: string,
): Promise<void> {
  await db
    .update(idempotencyOperations)
    .set({ taskId, updatedAt: new Date() })
    .where(eq(idempotencyOperations.id, id));
}

/** 把 in_progress 的幂等记录推进到终态；条件更新保证不覆盖已有终态。 */
export async function settleOperation(input: {
  id: string;
  status: Exclude<OperationState, 'in_progress'>;
  resultRef?: Record<string, unknown>;
  error?: string;
}): Promise<IdempotencyOperationRow | null> {
  const rows = await db
    .update(idempotencyOperations)
    .set({
      status: input.status,
      resultRef: input.resultRef ?? {},
      error: input.error ?? '',
      finishedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(idempotencyOperations.id, input.id),
        eq(idempotencyOperations.status, 'in_progress'),
      ),
    )
    .returning();
  return rows[0] ?? null;
}

/** 查询一条幂等记录（供重复请求返回原任务/结果状态）。 */
export async function getOperation(
  ownerId: string,
  operation: string,
  key: string,
): Promise<IdempotencyOperationRow | null> {
  const rows = await db
    .select()
    .from(idempotencyOperations)
    .where(
      and(
        eq(idempotencyOperations.ownerId, ownerId),
        eq(idempotencyOperations.operation, operation),
        eq(idempotencyOperations.opKey, key),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * 清理超过保留期的幂等记录；只删记录本身，不碰关联业务数据。
 * 默认 7 天。返回删除条数。
 */
export async function cleanupIdempotency(retentionDays = 7): Promise<{ removed: number }> {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
  const rows = await db
    .delete(idempotencyOperations)
    .where(lt(idempotencyOperations.createdAt, cutoff))
    .returning({ id: idempotencyOperations.id });
  return { removed: rows.length };
}
