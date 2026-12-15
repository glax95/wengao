import 'server-only';
import { createHash } from 'node:crypto';
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { p157SourceEvents, type P157SourceEventRow } from '@/lib/db/schema';

/**
 * P16 §2.6：来源增量事件状态机。
 *
 * pending ──claim──> processing ──success──> processed
 *                       │
 *                       ├──retry──> failed ──claim──> processing
 *                       ├──stale──> failed / dead_letter
 *                       ├──invalid / deleted / disabled──> skipped
 *
 * 领取用 FOR UPDATE SKIP LOCKED，多个 Worker 不会重复处理同一批事件；
 * 每次领取原子自增 attempts，过期租约由 reconcile 回收，不让单个旧事件永久卡队列。
 */
export const SOURCE_EVENT_LEASE_MS = 5 * 60_000;
export const SOURCE_EVENT_MAX_ATTEMPTS = 4;

export type ClaimedSourceEvent = Pick<
  P157SourceEventRow,
  'id' | 'ownerId' | 'sourceType' | 'sourceId' | 'fingerprint' | 'attempts' | 'checkpointCursor'
>;

type RawClaimed = {
  id: string;
  owner_id: string;
  source_type: string;
  source_id: string;
  fingerprint: string;
  attempts: string | number;
  checkpoint_cursor: string;
};

/** 原子领取一批待处理来源事件，领取时加 lease 并递增 attempts。 */
export async function claimSourceEvents(
  ownerId: string,
  limit = 20,
  leaseMs = SOURCE_EVENT_LEASE_MS,
): Promise<ClaimedSourceEvent[]> {
  const { rows } = await db.execute(sql`
    WITH picked AS (
      SELECT id
      FROM p157_source_events
      WHERE owner_id = ${ownerId}::uuid
        AND status IN ('pending', 'failed')
        AND (lease_until IS NULL OR lease_until < now())
        AND attempts < ${SOURCE_EVENT_MAX_ATTEMPTS}
      ORDER BY created_at, id
      FOR UPDATE SKIP LOCKED
      LIMIT ${Math.max(1, Math.min(50, limit))}
    )
    UPDATE p157_source_events e
    SET status = 'processing',
        attempts = e.attempts + 1,
        lease_until = now() + (${leaseMs}::text || ' milliseconds')::interval,
        last_error = ''
    FROM picked
    WHERE e.id = picked.id
    RETURNING e.id, e.owner_id, e.source_type, e.source_id, e.fingerprint,
      e.attempts, e.checkpoint_cursor
  `);
  return rows.map((row) => {
    const r = row as RawClaimed;
    return {
      id: String(r.id),
      ownerId: String(r.owner_id),
      sourceType: String(r.source_type),
      sourceId: String(r.source_id),
      fingerprint: String(r.fingerprint ?? ''),
      attempts: Number(r.attempts),
      checkpointCursor: String(r.checkpoint_cursor ?? ''),
    };
  });
}

/** 过期租约回收；未耗尽尝试次数回 failed，耗尽则进 dead_letter。 */
export async function reconcileStaleSourceEvents(): Promise<{ recovered: number; deadLettered: number }> {
  const stale = and(eq(p157SourceEvents.status, 'processing'), lt(p157SourceEvents.leaseUntil, sql`now()`));
  const recovered = await db.update(p157SourceEvents)
    .set({
      status: 'failed',
      leaseUntil: null,
      lastError: sql`CASE WHEN ${p157SourceEvents.lastError} = '' THEN '租约超时，等待重试' ELSE ${p157SourceEvents.lastError} END`,
    })
    .where(and(stale, lt(p157SourceEvents.attempts, SOURCE_EVENT_MAX_ATTEMPTS)))
    .returning({ id: p157SourceEvents.id });
  const deadLettered = await db.update(p157SourceEvents)
    .set({
      status: 'dead_letter',
      leaseUntil: null,
      lastError: sql`CASE WHEN ${p157SourceEvents.lastError} = '' THEN '租约超时且尝试次数已达上限' ELSE ${p157SourceEvents.lastError} END`,
    })
    .where(and(stale, sql`${p157SourceEvents.attempts} >= ${SOURCE_EVENT_MAX_ATTEMPTS}`))
    .returning({ id: p157SourceEvents.id });
  return { recovered: recovered.length, deadLettered: deadLettered.length };
}

/** 将本批次来源事件标记为已处理，并记录对应扫描游标。 */
export async function markSourceEventsProcessed(
  ownerId: string,
  ids: string[],
  checkpointCursor?: string | undefined,
): Promise<void> {
  if (ids.length === 0) return;
  await db.update(p157SourceEvents)
    .set({
      status: 'processed',
      processedAt: new Date(),
      leaseUntil: null,
      lastError: '',
      ...(checkpointCursor ? { checkpointCursor: checkpointCursor.slice(0, 200) } : {}),
    })
    .where(and(
      eq(p157SourceEvents.ownerId, ownerId),
      inArray(p157SourceEvents.id, ids),
    ));
}

/** 失败后不增加 attempts（领取时已自增），只放回可重试队列；超过上限进死信。 */
export async function failSourceEvents(
  ownerId: string,
  ids: string[],
  error: string,
): Promise<void> {
  if (ids.length === 0) return;
  const clean = error.slice(0, 300);
  const rows = await db.select({ id: p157SourceEvents.id, attempts: p157SourceEvents.attempts })
    .from(p157SourceEvents)
    .where(and(eq(p157SourceEvents.ownerId, ownerId), inArray(p157SourceEvents.id, ids)));
  const retryIds = rows.filter((r) => r.attempts < SOURCE_EVENT_MAX_ATTEMPTS).map((r) => r.id);
  const deadIds = rows.filter((r) => r.attempts >= SOURCE_EVENT_MAX_ATTEMPTS).map((r) => r.id);
  const active = and(
    eq(p157SourceEvents.ownerId, ownerId),
    sql`${p157SourceEvents.status} IN ('processing','failed')`,
  );
  if (retryIds.length > 0) {
    await db.update(p157SourceEvents)
      .set({ status: 'failed', leaseUntil: null, lastError: clean })
      .where(and(active, inArray(p157SourceEvents.id, retryIds)));
  }
  if (deadIds.length > 0) {
    await db.update(p157SourceEvents)
      .set({ status: 'dead_letter', leaseUntil: null, lastError: clean })
      .where(and(active, inArray(p157SourceEvents.id, deadIds)));
  }
}

/** 来源被删除、禁用、不存在或类型不支持：明确落 skipped，不再进入任何重试。 */
export async function skipSourceEvents(
  ownerId: string,
  entries: Array<{ id: string; reason: string }>,
): Promise<void> {
  if (entries.length === 0) return;
  for (const entry of entries) {
    await db.update(p157SourceEvents)
      .set({
        status: 'skipped',
        processedAt: new Date(),
        leaseUntil: null,
        lastError: entry.reason.slice(0, 300),
      })
      .where(and(
        eq(p157SourceEvents.ownerId, ownerId),
        eq(p157SourceEvents.id, entry.id),
      ));
  }
}

/** 批次 checkpoint：按事件创建时间 + id 生成稳定游标，重放可识别同一窗口。 */
export function checkpointOf(events: ClaimedSourceEvent[]): string {
  if (events.length === 0) return '';
  const sorted = [...events].sort((a, b) => a.id.localeCompare(b.id));
  return `event-batch:${sorted.map((e) => e.id).join(',')}`;
}

export function batchIdOf(ownerId: string, events: ClaimedSourceEvent[]): string {
  const ids = [...events].map((e) => e.id).sort().join(',');
  // 稳定摘要避免 id 列表过长撑爆幂等键。
  return createHash('sha256').update(`${ownerId}:${ids}`).digest('hex').slice(0, 32);
}
