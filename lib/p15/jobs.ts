import 'server-only';
import { and, eq, isNull, or, lt, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { p15Jobs, type P15JobRow } from '@/lib/db/schema';

/**
 * P15 异步任务状态机（§28.4）：
 * - pending → running → done / failed / cancelled；
 * - 幂等键唯一，同键不重复执行不重复扣费；
 * - 取消只影响尚未完成的任务（done/failed 不可取消）；
 * - 租约超时回收僵尸任务（running 超过 leaseUntil 视为可重试）；
 * - 每次执行有界尝试，错误可见。
 */

const LEASE_MS = 60_000;
const MAX_ATTEMPTS = 3;

export class JobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JobError';
  }
}

/** 创建任务：幂等键冲突返回既有任务，不重复执行。 */
export async function createJob(input: {
  ownerId: string;
  jobType: 'review' | 'growth' | 'topic_candidate';
  idempotencyKey: string;
  inputJson?: Record<string, unknown>;
}): Promise<{ job: P15JobRow; created: boolean }> {
  const [existing] = await db.select().from(p15Jobs)
    .where(and(eq(p15Jobs.ownerId, input.ownerId), eq(p15Jobs.idempotencyKey, input.idempotencyKey)))
    .limit(1);
  if (existing) return { job: existing, created: false };
  const [row] = await db.insert(p15Jobs).values({
    ownerId: input.ownerId,
    jobType: input.jobType,
    idempotencyKey: input.idempotencyKey,
    status: 'pending',
    inputJson: input.inputJson ?? {},
  }).onConflictDoNothing().returning();
  const job = row ?? (await db.select().from(p15Jobs)
    .where(and(eq(p15Jobs.ownerId, input.ownerId), eq(p15Jobs.idempotencyKey, input.idempotencyKey)))
    .limit(1))[0];
  if (!job) throw new JobError('任务创建失败');
  return { job, created: Boolean(row) };
}

/** 领取任务（带尝试次数自增与上限）：pending 或租约超时的 running 可被领取；超过上限、已取消的不再领取。 */
export async function claimJobWithAttempts(ownerId: string, jobId: string): Promise<P15JobRow | null> {
  const leaseUntil = new Date(Date.now() + LEASE_MS);
  const rows = await db.update(p15Jobs)
    .set({
      status: 'running',
      attempts: sql`${p15Jobs.attempts} + 1`,
      leaseUntil,
      updatedAt: new Date(),
    })
    .where(and(
      eq(p15Jobs.id, jobId),
      eq(p15Jobs.ownerId, ownerId),
      eq(p15Jobs.cancelRequested, false),
      lt(p15Jobs.attempts, MAX_ATTEMPTS),
      or(
        eq(p15Jobs.status, 'pending'),
        and(eq(p15Jobs.status, 'running'), or(isNull(p15Jobs.leaseUntil), lt(p15Jobs.leaseUntil, new Date()))),
      ),
    ))
    .returning();
  return rows[0] ?? null;
}

/** 执行前检查取消标志；已请求取消立即停止，不再调用模型。 */
export async function isCancelRequested(ownerId: string, jobId: string): Promise<boolean> {
  const [row] = await db.select({ cancelRequested: p15Jobs.cancelRequested, status: p15Jobs.status })
    .from(p15Jobs)
    .where(and(eq(p15Jobs.id, jobId), eq(p15Jobs.ownerId, ownerId)))
    .limit(1);
  return !row || row.cancelRequested || row.status === 'cancelled';
}

/** 完成任务：写结果引用；已取消的任务不覆盖为 done。 */
export async function completeJob(ownerId: string, jobId: string, resultRef?: string): Promise<P15JobRow | null> {
  const [current] = await db.select({ cancelRequested: p15Jobs.cancelRequested })
    .from(p15Jobs)
    .where(and(eq(p15Jobs.id, jobId), eq(p15Jobs.ownerId, ownerId)))
    .limit(1);
  if (!current) return null;
  const rows = await db.update(p15Jobs)
    .set({
      status: current.cancelRequested ? 'cancelled' : 'done',
      ...(resultRef ? { resultRef } : {}),
      lastError: '',
      leaseUntil: null,
      updatedAt: new Date(),
    })
    .where(and(eq(p15Jobs.id, jobId), eq(p15Jobs.ownerId, ownerId), eq(p15Jobs.status, 'running')))
    .returning();
  return rows[0] ?? null;
}

/** 失败：错误可见，可重试（回到 pending）；超过上限停为 failed。 */
export async function failJob(ownerId: string, jobId: string, error: string): Promise<P15JobRow | null> {
  const [job] = await db.select().from(p15Jobs)
    .where(and(eq(p15Jobs.id, jobId), eq(p15Jobs.ownerId, ownerId)))
    .limit(1);
  if (!job || job.status === 'cancelled') return null;
  const nextStatus = job.attempts >= MAX_ATTEMPTS ? 'failed' : 'pending';
  const [row] = await db.update(p15Jobs)
    .set({ status: nextStatus, lastError: error.slice(0, 1000), leaseUntil: null, updatedAt: new Date() })
    .where(and(eq(p15Jobs.id, jobId), eq(p15Jobs.ownerId, ownerId)))
    .returning();
  return row ?? null;
}

/** 用户取消：只对未完成任务生效（done/failed 不可取消）。 */
export async function cancelJob(ownerId: string, jobId: string): Promise<P15JobRow | null> {
  const [row] = await db.update(p15Jobs)
    .set({ cancelRequested: true, status: 'cancelled', leaseUntil: null, updatedAt: new Date() })
    .where(and(
      eq(p15Jobs.id, jobId),
      eq(p15Jobs.ownerId, ownerId),
      or(eq(p15Jobs.status, 'pending'), eq(p15Jobs.status, 'running')),
    ))
    .returning();
  return row ?? null;
}

/** 回收僵尸任务：running 且租约超时且未请求取消的，重置为 pending 供重试。 */
export async function reapStaleJobs(now = new Date()): Promise<number> {
  const rows = await db.update(p15Jobs)
    .set({ status: 'pending', leaseUntil: null, updatedAt: now })
    .where(and(
      eq(p15Jobs.status, 'running'),
      eq(p15Jobs.cancelRequested, false),
      lt(p15Jobs.leaseUntil, now),
    ))
    .returning({ id: p15Jobs.id });
  return rows.length;
}

/** 读取任务（owner 隔离）。 */
export async function getJob(ownerId: string, jobId: string): Promise<P15JobRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(jobId)) return null;
  const [row] = await db.select().from(p15Jobs)
    .where(and(eq(p15Jobs.id, jobId), eq(p15Jobs.ownerId, ownerId)))
    .limit(1);
  return row ?? null;
}

/** 列出任务（owner 隔离）。 */
export async function listJobs(ownerId: string, jobType?: string): Promise<P15JobRow[]> {
  const conds = [eq(p15Jobs.ownerId, ownerId)];
  if (jobType) conds.push(eq(p15Jobs.jobType, jobType));
  return db.select().from(p15Jobs).where(and(...conds)).orderBy(p15Jobs.createdAt);
}
