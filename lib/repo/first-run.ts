import 'server-only';
import { and, eq, isNull, lte, or, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  projectFirstRuns,
  type FirstRunStatus,
  type ProjectFirstRunRow,
} from '@/lib/db/schema';
import { ownsProject } from '@/lib/repo/conversation';

/**
 * 首轮启动状态仓储。所有入口先过项目归属校验；状态迁移全部是带版本条件的 CAS。
 * 抢占用一条原子 UPDATE：并发只有一个请求能拿到 processing；过租约的 processing 可回收。
 */

/** 一条 processing 最长独占多久，超时后允许新的请求抢占重试。 */
export const FIRST_RUN_LEASE_MS = 60_000;

export function firstOpeningDedupeKey(projectId: string): string {
  return `first-opening:${projectId}`;
}

export function firstRunIdempotencyKey(projectId: string): string {
  return `first-response:${projectId}`;
}

/** 回应与降级说明分开去重：先失败再重试时，真实回应不会被旧的降级行吞掉。 */
export function firstReplyDedupeKey(projectId: string): string {
  return `first-response:${projectId}:reply`;
}

export function firstDegradedDedupeKey(projectId: string): string {
  return `first-response:${projectId}:degraded`;
}

async function requireProject(ownerId: string, projectId: string): Promise<void> {
  if (!(await ownsProject(ownerId, projectId))) throw new Error('找不到这本稿子');
}

/** 老项目没有状态行时返回 null；调用方不得替历史项目补造首轮。 */
export async function getFirstRun(
  ownerId: string,
  projectId: string,
): Promise<ProjectFirstRunRow | null> {
  await requireProject(ownerId, projectId);
  const rows = await db
    .select()
    .from(projectFirstRuns)
    .where(and(eq(projectFirstRuns.projectId, projectId), eq(projectFirstRuns.ownerId, ownerId)))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * 建项目时先落一行 pending，并把作者首句原样存进 opening_text。
 * 已存在时原样返回旧行，不改 opening_text、不重置状态。
 */
export async function ensureFirstRun(input: {
  ownerId: string;
  projectId: string;
  openingText: string;
}): Promise<ProjectFirstRunRow> {
  if (!input.openingText.trim()) throw new Error('首句不能为空');
  await requireProject(input.ownerId, input.projectId);
  const rows = await db
    .insert(projectFirstRuns)
    .values({
      projectId: input.projectId,
      ownerId: input.ownerId,
      status: 'pending',
      openingText: input.openingText,
      idempotencyKey: firstRunIdempotencyKey(input.projectId),
    })
    .onConflictDoNothing()
    .returning();
  if (rows[0]) return rows[0];
  const existing = await getFirstRun(input.ownerId, input.projectId);
  if (!existing) throw new Error('初始化首轮状态失败');
  return existing;
}

/**
 * 抢占执行权：pending，或 lease_until 已过（含空值）的 processing，才允许转 processing。
 * version +1、attempts +1、写入新租约；并发下只有一条 UPDATE 能返回行。
 */
export async function claimFirstRun(
  ownerId: string,
  projectId: string,
): Promise<ProjectFirstRunRow | null> {
  await requireProject(ownerId, projectId);
  const now = new Date();
  const rows = await db
    .update(projectFirstRuns)
    .set({
      status: 'processing',
      version: sql`${projectFirstRuns.version} + 1`,
      attempts: sql`${projectFirstRuns.attempts} + 1`,
      leaseUntil: new Date(now.getTime() + FIRST_RUN_LEASE_MS),
      updatedAt: now,
    })
    .where(
      and(
        eq(projectFirstRuns.projectId, projectId),
        eq(projectFirstRuns.ownerId, ownerId),
        or(
          eq(projectFirstRuns.status, 'pending'),
          and(
            eq(projectFirstRuns.status, 'processing'),
            or(isNull(projectFirstRuns.leaseUntil), lte(projectFirstRuns.leaseUntil, now)),
          ),
        ),
      ),
    )
    .returning();
  return rows[0] ?? null;
}

/** 显式重试：只能从 failed 转回 pending，且版本必须等于调用方读到的值。 */
export async function retryFirstRun(
  ownerId: string,
  projectId: string,
  expectedVersion: number,
): Promise<ProjectFirstRunRow | null> {
  await requireProject(ownerId, projectId);
  const rows = await db
    .update(projectFirstRuns)
    .set({
      status: 'pending',
      error: '',
      leaseUntil: null,
      version: sql`${projectFirstRuns.version} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(projectFirstRuns.projectId, projectId),
        eq(projectFirstRuns.ownerId, ownerId),
        eq(projectFirstRuns.status, 'failed'),
        eq(projectFirstRuns.version, expectedVersion),
      ),
    )
    .returning();
  return rows[0] ?? null;
}

/** 把 Agent 任务 id 写回状态行；版本 CAS 防止过期 worker 覆盖新的抢占。 */
export async function attachFirstRunTask(input: {
  ownerId: string;
  projectId: string;
  expectedVersion: number;
  taskId: string;
}): Promise<ProjectFirstRunRow | null> {
  await requireProject(input.ownerId, input.projectId);
  const rows = await db
    .update(projectFirstRuns)
    .set({
      taskId: input.taskId,
      version: sql`${projectFirstRuns.version} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(projectFirstRuns.projectId, input.projectId),
        eq(projectFirstRuns.ownerId, input.ownerId),
        eq(projectFirstRuns.status, 'processing'),
        eq(projectFirstRuns.version, input.expectedVersion),
      ),
    )
    .returning();
  return rows[0] ?? null;
}

/** 终态落库：completed/failed 都清掉租约；只接受当前 processing 版本。 */
export async function settleFirstRun(input: {
  ownerId: string;
  projectId: string;
  expectedVersion: number;
  status: Extract<FirstRunStatus, 'completed' | 'failed'>;
  error?: string | undefined;
}): Promise<ProjectFirstRunRow | null> {
  await requireProject(input.ownerId, input.projectId);
  const rows = await db
    .update(projectFirstRuns)
    .set({
      status: input.status,
      error: input.status === 'failed' ? (input.error ?? '首轮回应失败') : '',
      leaseUntil: null,
      version: sql`${projectFirstRuns.version} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(projectFirstRuns.projectId, input.projectId),
        eq(projectFirstRuns.ownerId, input.ownerId),
        eq(projectFirstRuns.status, 'processing'),
        eq(projectFirstRuns.version, input.expectedVersion),
      ),
    )
    .returning();
  return rows[0] ?? null;
}
