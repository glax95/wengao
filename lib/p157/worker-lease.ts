import 'server-only';
import { sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';

/**
 * P16 §2.6：数据库行租约。
 *
 * 不用 PostgreSQL session advisory lock：Neon Serverless 走 WebSocket 连接池，
 * 同一个会话不保证被同一 Worker 连续复用；行租约在本地 pg 与 Neon 上语义一致。
 * 租约只描述「谁在当前时间片负责轮询」，不承载用户内容。
 */
const LEASE_KEY = 'p157-worker';
const ZERO_HOLDER = '00000000-0000-0000-0000-000000000000';

export const WORKER_LEASE_MS = 60_000;
export const WORKER_HEARTBEAT_MS = 15_000;

export type WorkerStatus = {
  healthy: boolean;
  holderId: string;
  leaseUntil: string;
  lastTickAt: string | null;
  lastSuccessAt: string | null;
  lastError: string;
};

type RawWorkerStatus = {
  holder_id: string;
  lease_until: string | Date;
  last_tick_at: string | Date | null;
  last_success_at: string | Date | null;
  last_error: string | null;
  healthy: boolean | string;
};

const iso = (value: string | Date | null | undefined): string | null => {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
};

/**
 * 原子抢主：租约过期，或租约本来就是自己持有，才能拿到/续上租约。
 * acquiredAt 用 CASE 保留原持有者的真实取得时间，避免误报接管时间。
 */
export async function tryAcquireWorkerLease(
  holderId: string,
  leaseMs = WORKER_LEASE_MS,
): Promise<boolean> {
  const { rows } = await db.execute(sql`
    UPDATE p157_worker_leases
    SET holder_id = ${holderId}::uuid,
        lease_until = now() + (${leaseMs}::text || ' milliseconds')::interval,
        heartbeat_at = now(),
        acquired_at = CASE WHEN holder_id = ${holderId}::uuid THEN acquired_at ELSE now() END
    WHERE lease_key = ${LEASE_KEY}
      AND (lease_until <= now() OR holder_id = ${holderId}::uuid)
    RETURNING holder_id
  `);
  return rows.length > 0;
}

/** 已持锁实例续租；租约一旦过期就不允许旧实例续回，防止双主。 */
export async function renewWorkerLease(
  holderId: string,
  leaseMs = WORKER_LEASE_MS,
): Promise<boolean> {
  const { rows } = await db.execute(sql`
    UPDATE p157_worker_leases
    SET lease_until = now() + (${leaseMs}::text || ' milliseconds')::interval,
        heartbeat_at = now()
    WHERE lease_key = ${LEASE_KEY}
      AND holder_id = ${holderId}::uuid
      AND lease_until > now()
    RETURNING holder_id
  `);
  return rows.length > 0;
}

/** 查询指定实例是否仍持有未过期的 Worker 主租约。 */
export async function isWorkerLeaseHeld(holderId: string): Promise<boolean> {
  const { rows } = await db.execute(sql`
    SELECT holder_id = ${holderId}::uuid AND lease_until > now() AS held
    FROM p157_worker_leases
    WHERE lease_key = ${LEASE_KEY}
  `);
  const value = rows[0]?.held;
  return value === true || value === 't' || value === 'true';
}

/** 受控停止时主动让主；WHERE 限定 holder，避免误放掉已接管者的租约。 */
export async function releaseWorkerLease(holderId: string): Promise<void> {
  await db.execute(sql`
    UPDATE p157_worker_leases
    SET holder_id = ${ZERO_HOLDER}::uuid,
        lease_until = now() - interval '1 second',
        heartbeat_at = now()
    WHERE lease_key = ${LEASE_KEY}
      AND holder_id = ${holderId}::uuid
  `);
}

/** 每轮真实轮询写一条心跳；保留 24 小时，过期留痕自动清理。 */
export async function recordWorkerHeartbeat(input: {
  holderId: string;
  processedCount: number;
  lastError: string;
}): Promise<void> {
  await db.execute(sql`
    INSERT INTO p157_worker_heartbeats (holder_id, last_tick_at, processed_count, last_error)
    VALUES (${input.holderId}::uuid, now(), ${input.processedCount}, ${input.lastError.slice(0, 300)})
  `);
  await db.execute(sql`
    DELETE FROM p157_worker_heartbeats WHERE created_at < now() - interval '24 hours'
  `);
}

/** 供页面如实显示后台发现是否运行；不根据页面访问情况猜测。 */
export async function getWorkerStatus(): Promise<WorkerStatus> {
  const { rows } = await db.execute(sql`
    SELECT
      l.holder_id::text AS holder_id,
      l.lease_until,
      l.lease_until > now() AS healthy,
      (SELECT h.last_tick_at FROM p157_worker_heartbeats h
        WHERE h.holder_id = l.holder_id ORDER BY h.last_tick_at DESC LIMIT 1) AS last_tick_at,
      (SELECT h.last_tick_at FROM p157_worker_heartbeats h
        WHERE h.holder_id = l.holder_id AND h.last_error = ''
        ORDER BY h.last_tick_at DESC LIMIT 1) AS last_success_at,
      (SELECT h.last_error FROM p157_worker_heartbeats h
        WHERE h.holder_id = l.holder_id ORDER BY h.last_tick_at DESC LIMIT 1) AS last_error
    FROM p157_worker_leases l
    WHERE l.lease_key = ${LEASE_KEY}
  `);
  const row = rows[0] as RawWorkerStatus | undefined;
  if (!row) {
    return {
      healthy: false,
      holderId: ZERO_HOLDER,
      leaseUntil: '',
      lastTickAt: null,
      lastSuccessAt: null,
      lastError: 'Worker 租约记录不存在',
    };
  }
  return {
    healthy: row.healthy === true || row.healthy === 't' || row.healthy === 'true',
    holderId: String(row.holder_id),
    leaseUntil: iso(row.lease_until) ?? '',
    lastTickAt: iso(row.last_tick_at),
    lastSuccessAt: iso(row.last_success_at),
    lastError: String(row.last_error ?? ''),
  };
}
