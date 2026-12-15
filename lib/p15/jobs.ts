import 'server-only';
import { and, eq, gte, isNull, or, lt, lte, sql } from 'drizzle-orm';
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
  jobType: 'review' | 'growth' | 'topic_candidate' | 'topic_discovery';
  idempotencyKey: string;
  inputJson?: Record<string, unknown>;
  /** 可选：在 SQL 内原子校验同 owner 未完成任务上限，不依赖先 count 后 insert。 */
  maxActiveJobs?: number;
}): Promise<{ job: P15JobRow; created: boolean }> {
  if (typeof input.maxActiveJobs === 'number') {
    return createJobWithConcurrencyLimit({
      ownerId: input.ownerId,
      jobType: input.jobType,
      idempotencyKey: input.idempotencyKey,
      ...(input.inputJson ? { inputJson: input.inputJson } : {}),
    }, input.maxActiveJobs);
  }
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

/**
 * §2.6#11：owner 并发上限必须在 SQL 内原子判定。
 * 同一 owner 的并发创建即使同时到达，也只会有一个 INSERT 成功；
 * 幂等键冲突时仍返回既有任务，不误报为新建。
 */
export async function createJobWithConcurrencyLimit(
  input: {
    ownerId: string;
    jobType: 'review' | 'growth' | 'topic_candidate' | 'topic_discovery';
    idempotencyKey: string;
    inputJson?: Record<string, unknown>;
  },
  maxActiveJobs: number,
): Promise<{ job: P15JobRow; created: boolean }> {
  const cap = Math.max(1, Math.floor(maxActiveJobs));
  const { rows } = await db.execute(sql`
    INSERT INTO p15_jobs
      (owner_id, job_type, idempotency_key, status, attempts, last_error,
       cancel_requested, next_attempt_at, input_json, created_at, updated_at)
    SELECT ${input.ownerId}::uuid, ${input.jobType}, ${input.idempotencyKey},
      'pending', 0, '', false, now(), ${JSON.stringify(input.inputJson ?? {})}::jsonb, now(), now()
    WHERE (
      SELECT count(*)::int FROM p15_jobs
      WHERE owner_id = ${input.ownerId}::uuid AND status IN ('pending', 'running')
    ) < ${cap}
    ON CONFLICT (owner_id, idempotency_key) DO NOTHING
    RETURNING id
  `);
  const insertedId = rows[0]?.id;
  if (insertedId) {
    const [job] = await db.select().from(p15Jobs)
      .where(and(eq(p15Jobs.id, String(insertedId)), eq(p15Jobs.ownerId, input.ownerId)))
      .limit(1);
    if (!job) throw new JobError('任务创建失败');
    return { job, created: true };
  }
  const [existing] = await db.select().from(p15Jobs)
    .where(and(eq(p15Jobs.ownerId, input.ownerId), eq(p15Jobs.idempotencyKey, input.idempotencyKey)))
    .limit(1);
  if (existing) return { job: existing, created: false };
  throw new JobError(`当前作者已有 ${cap} 个未完成任务，请稍后再试`);
}

/** 领取任务（带尝试次数自增与上限）：pending 或租约超时的 running 可被领取；超过上限、已取消的不再领取。 */
export async function claimJobWithAttempts(ownerId: string, jobId: string): Promise<P15JobRow | null> {
  const now = new Date();
  const leaseUntil = new Date(now.getTime() + LEASE_MS);
  const rows = await db.update(p15Jobs)
    .set({
      status: 'running',
      attempts: sql`${p15Jobs.attempts} + 1`,
      leaseUntil,
      nextAttemptAt: now,
      updatedAt: now,
    })
    .where(and(
      eq(p15Jobs.id, jobId),
      eq(p15Jobs.ownerId, ownerId),
      eq(p15Jobs.cancelRequested, false),
      lt(p15Jobs.attempts, MAX_ATTEMPTS),
      // 到期判断以数据库时钟为准，避免应用服务器与 Postgres 的轻微时钟差导致任务延迟领取。
      lte(p15Jobs.nextAttemptAt, sql`now()`),
      or(
        eq(p15Jobs.status, 'pending'),
        and(eq(p15Jobs.status, 'running'), or(isNull(p15Jobs.leaseUntil), lt(p15Jobs.leaseUntil, sql`now()`))),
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
  // 指数退避：第 1 次失败 15s，第 2 次 60s；超过上限停为 failed 不再自动重试。
  const backoffMs = nextStatus === 'pending' ? Math.min(60_000, 15_000 * 2 ** Math.max(0, job.attempts - 1)) : 0;
  const [row] = await db.update(p15Jobs)
    .set({
      status: nextStatus,
      lastError: error.slice(0, 1000),
      leaseUntil: null,
      nextAttemptAt: new Date(Date.now() + backoffMs),
      updatedAt: new Date(),
    })
    .where(and(
      eq(p15Jobs.id, jobId),
      eq(p15Jobs.ownerId, ownerId),
      eq(p15Jobs.status, 'running'),
      eq(p15Jobs.cancelRequested, false),
    ))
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

/** 回收僵尸任务：running 且租约超时且未请求取消的，按剩余尝试次数回到 pending 或停为 failed。 */
export async function reapStaleJobs(now = new Date()): Promise<number> {
  const stale = and(
    eq(p15Jobs.status, 'running'),
    eq(p15Jobs.cancelRequested, false),
    lt(p15Jobs.leaseUntil, now),
  );
  const recovered = await db.update(p15Jobs)
    .set({ status: 'pending', leaseUntil: null, updatedAt: now })
    .where(and(stale, lt(p15Jobs.attempts, MAX_ATTEMPTS)))
    .returning({ id: p15Jobs.id });
  // 尝试次数已耗尽的僵尸不能再回到 pending（否则永远领不到），明确停为 failed。
  const exhausted = await db.update(p15Jobs)
    .set({
      status: 'failed', leaseUntil: null, updatedAt: now,
      lastError: '租约超时且尝试次数已达上限',
    })
    .where(and(stale, gte(p15Jobs.attempts, MAX_ATTEMPTS)))
    .returning({ id: p15Jobs.id });
  return recovered.length + exhausted.length;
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

/** Worker 批量领取：列出到期的 pending / 租约超时的 running，按 owner 逐个 claim。 */
export async function listDueJobs(limit = 8): Promise<P15JobRow[]> {
  return db.select().from(p15Jobs)
    .where(and(
      eq(p15Jobs.cancelRequested, false),
      lt(p15Jobs.attempts, MAX_ATTEMPTS),
      // 到期判断以数据库时钟为准，避免应用服务器与 Postgres 的轻微时钟差导致任务延迟领取。
      lte(p15Jobs.nextAttemptAt, sql`now()`),
      or(
        eq(p15Jobs.status, 'pending'),
        and(eq(p15Jobs.status, 'running'), or(isNull(p15Jobs.leaseUntil), lt(p15Jobs.leaseUntil, sql`now()`))),
      ),
    ))
    .orderBy(p15Jobs.createdAt)
    .limit(limit);
}

/** 长时间任务续租：仅 running 且未请求取消的任务可续，避免与取消竞争。 */
export async function renewLease(ownerId: string, jobId: string): Promise<boolean> {
  const rows = await db.update(p15Jobs)
    .set({ leaseUntil: new Date(Date.now() + LEASE_MS), updatedAt: new Date() })
    .where(and(eq(p15Jobs.id, jobId), eq(p15Jobs.ownerId, ownerId), eq(p15Jobs.status, 'running'), eq(p15Jobs.cancelRequested, false)))
    .returning({ id: p15Jobs.id });
  return rows.length > 0;
}

/** 用户主动重试失败任务：清空错误与退避，尝试次数归零；不可重试已取消任务。 */
export async function retryJob(ownerId: string, jobId: string): Promise<P15JobRow | null> {
  const [row] = await db.update(p15Jobs)
    .set({
      status: 'pending',
      attempts: 0,
      lastError: '',
      cancelRequested: false,
      nextAttemptAt: new Date(),
      leaseUntil: null,
      updatedAt: new Date(),
    })
    .where(and(eq(p15Jobs.id, jobId), eq(p15Jobs.ownerId, ownerId), eq(p15Jobs.status, 'failed')))
    .returning();
  return row ?? null;
}

/** 同一 owner 的高成本任务并发上限（pending + running）。 */
export async function countActiveJobs(ownerId: string, jobType?: string): Promise<number> {
  const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(p15Jobs)
    .where(and(
      eq(p15Jobs.ownerId, ownerId),
      or(eq(p15Jobs.status, 'pending'), eq(p15Jobs.status, 'running')),
      ...(jobType ? [eq(p15Jobs.jobType, jobType)] : []),
    ));
  return row?.count ?? 0;
}

export const JOB_LEASE_MS = LEASE_MS;
export const JOB_MAX_ATTEMPTS = MAX_ATTEMPTS;
