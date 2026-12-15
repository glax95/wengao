import 'server-only';
import { randomUUID } from 'node:crypto';
import {
  cancelJob, claimJobWithAttempts, completeJob, createJob, failJob,
  isCancelRequested, listDueJobs, renewLease, reapStaleJobs, retryJob,
} from '@/lib/p15/jobs';
import { executeP157Job } from './job-handler';
import { listOwnersWithPendingSourceEvents, probeSourceEventSource } from './sources';
import {
  batchIdOf, checkpointOf, claimSourceEvents, failSourceEvents,
  markSourceEventsProcessed, reconcileStaleSourceEvents, skipSourceEvents,
  type ClaimedSourceEvent,
} from './source-events';
import {
  isWorkerLeaseHeld, recordWorkerHeartbeat, releaseWorkerLease,
  renewWorkerLease, tryAcquireWorkerLease, WORKER_HEARTBEAT_MS,
} from './worker-lease';

/**
 * P16 §2.6：唯一 Worker 运行方式是独立进程 `npm run worker:p15`。
 * - instrumentation.ts 不再懒启动；页面/API 访问与后台执行解耦；
 * - 多实例用数据库行租约选主，主节点失效后租约过期，其他实例可接管；
 * - 心跳、最近成功轮询和失败原因写入数据库，页面可如实展示运行状态。
 */
const DEFAULT_POLL_MS = process.env.NODE_ENV === 'production' ? 15_000 : 5_000;
const BATCH = 3;
const MAX_ACTIVE_PER_OWNER = 3;
const JOB_HEARTBEAT_MS = 20_000;

const holderId = randomUUID();
const activeControllers = new Set<AbortController>();

let started = false;
let timer: ReturnType<typeof setInterval> | null = null;
let leaseTimer: ReturnType<typeof setInterval> | null = null;
let ticking = false;

/** 日志脱敏：密钥、cookie、长提示词一律不进普通日志。 */
export function sanitizeJobError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/sk-[A-Za-z0-9_-]{6,}/g, '[redacted-key]')
    .replace(/[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}/g, '[redacted-token]')
    .slice(0, 300);
}

function sourceEventIdsOf(job: { inputJson: Record<string, unknown> }): string[] {
  const value = job.inputJson?.sourceEventIds;
  if (!Array.isArray(value)) return [];
  return value.map(String).filter((id) => /^[0-9a-f-]{36}$/i.test(id));
}

async function processOne(jobId: string, ownerId: string, kind: string): Promise<number> {
  const claimed = await claimJobWithAttempts(ownerId, jobId);
  if (!claimed) return 0;
  const eventIds = sourceEventIdsOf(claimed);

  if (await isCancelRequested(ownerId, jobId)) {
    await failSourceEvents(ownerId, eventIds, '任务在执行前已取消');
    await cancelJob(ownerId, jobId);
    return 0;
  }

  const controller = new AbortController();
  activeControllers.add(controller);
  const heartbeat = setInterval(() => {
    void renewLease(ownerId, jobId);
  }, JOB_HEARTBEAT_MS);
  const watcher = setInterval(() => {
    void isCancelRequested(ownerId, jobId).then((cancelled) => {
      if (cancelled) controller.abort();
    });
  }, 2_000);

  try {
    const result = await executeP157Job(claimed, controller.signal);
    // 模型返回后、Worker 提交前的最后一道取消检查：被取消的输入绝不落正式结果。
    if (controller.signal.aborted || await isCancelRequested(ownerId, jobId)) {
      await failSourceEvents(ownerId, eventIds, '任务在模型返回后已取消，来源事件已释放');
      await cancelJob(ownerId, jobId);
      console.warn('[p15-worker] cancelled', jobId, kind);
      return 0;
    }
    const finished = await completeJob(ownerId, jobId, result.resultRef);
    console.warn('[p15-worker] done', jobId, kind, finished ? '1' : '0');
    return finished ? 1 : 0;
  } catch (error) {
    const message = sanitizeJobError(error);
    if (controller.signal.aborted || await isCancelRequested(ownerId, jobId)) {
      await failSourceEvents(ownerId, eventIds, `任务已取消：${message}`);
      await cancelJob(ownerId, jobId);
      console.warn('[p15-worker] cancelled', jobId, kind);
    } else {
      await failSourceEvents(ownerId, eventIds, message);
      const row = await failJob(ownerId, jobId, message);
      console.warn('[p15-worker] failed', jobId, kind, row?.status ?? 'unknown');
    }
    return 0;
  } finally {
    clearInterval(heartbeat);
    clearInterval(watcher);
    activeControllers.delete(controller);
  }
}

/**
 * 增量信号合并窗口：先把事件原子领取到 processing，验证来源，再以批次 checkpoint 创建任务。
 * 一个无法处理的旧事件会被明确 skipped，不会反复生成同一个已完成任务。
 */
async function scheduleIncrementalDiscovery(): Promise<number> {
  const owners = await listOwnersWithPendingSourceEvents(8);
  let scheduled = 0;
  for (const { ownerId } of owners) {
    if (!(await isWorkerLeaseHeld(holderId))) break;
    const claimed = await claimSourceEvents(ownerId, 10);
    if (claimed.length === 0) continue;

    const toSkip: Array<{ id: string; reason: string }> = [];
    const valid: ClaimedSourceEvent[] = [];
    for (const event of claimed) {
      const probe = await probeSourceEventSource({
        ownerId, sourceType: event.sourceType, sourceId: event.sourceId,
      });
      if (probe.ok) valid.push(event);
      else toSkip.push({ id: event.id, reason: probe.reason });
    }
    await skipSourceEvents(ownerId, toSkip);
    if (valid.length === 0) continue;

    const ids = valid.map((e) => e.id);
    const checkpoint = checkpointOf(valid);
    const batchId = batchIdOf(ownerId, valid);
    const attempt = Math.min(...valid.map((e) => e.attempts));
    try {
      const { job, created } = await createJob({
        ownerId,
        jobType: 'topic_discovery',
        idempotencyKey: `p157-incremental:${batchId}:${attempt}`,
        inputJson: {
          mode: 'rule',
          includeInsights: true,
          limitPerType: 12,
          sourceEventIds: ids,
          checkpointCursor: checkpoint,
        },
        maxActiveJobs: MAX_ACTIVE_PER_OWNER,
      });
      if (created) {
        scheduled += 1;
        continue;
      }
      if (job.status === 'done') {
        // 同一 checkpoint 的任务已完成：幂等重放只确认事件，不重复扣费。
        await markSourceEventsProcessed(ownerId, ids, checkpoint);
      } else if (job.status === 'failed' || job.status === 'cancelled') {
        // 终态任务不能永远挡住同一批次：放回失败队列，下一轮用新 attempt 键重新调度。
        await failSourceEvents(ownerId, ids, `关联后台任务已处于 ${job.status} 终态`);
        const retried = await retryJob(ownerId, job.id);
        if (retried) scheduled += 1;
      }
    } catch (error) {
      await failSourceEvents(ownerId, ids, sanitizeJobError(error));
    }
  }
  return scheduled;
}

async function tick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  let processed = 0;
  let lastError = '';
  const acquired = await tryAcquireWorkerLease(holderId);
  try {
    if (!acquired) return;
    await reconcileStaleSourceEvents();
    await reapStaleJobs();
    processed += await scheduleIncrementalDiscovery();
    const due = await listDueJobs(BATCH);
    for (const job of due) {
      if (!(await isWorkerLeaseHeld(holderId))) {
        for (const controller of activeControllers) controller.abort();
        break;
      }
      processed += await processOne(job.id, job.ownerId, job.jobType);
    }
  } catch (error) {
    lastError = sanitizeJobError(error);
    console.warn('[p15-worker] tick failed', lastError);
  } finally {
    if (acquired) {
      await recordWorkerHeartbeat({
        holderId,
        processedCount: processed,
        lastError,
      }).catch((error) => console.warn('[p15-worker] heartbeat failed', sanitizeJobError(error)));
    }
    ticking = false;
  }
}

/** 幂等启动；独立 Worker 进程调用。可用 P15_WORKER_ENABLED=0 关闭。 */
export function startP157Worker(): void {
  if (started || process.env.P15_WORKER_ENABLED === '0') return;
  started = true;
  const interval = Number(process.env.P15_POLL_MS ?? DEFAULT_POLL_MS);
  const pollMs = Number.isFinite(interval) && interval >= 1000 ? interval : DEFAULT_POLL_MS;
  timer = setInterval(() => { void tick(); }, pollMs);
  leaseTimer = setInterval(() => {
    void isWorkerLeaseHeld(holderId).then((held) => {
      if (!held) {
        for (const controller of activeControllers) controller.abort();
        return;
      }
      void renewWorkerLease(holderId);
    });
  }, WORKER_HEARTBEAT_MS);
  timer.unref?.();
  leaseTimer.unref?.();
  console.warn('[p15-worker] started', pollMs, holderId.slice(0, 8));
  void tick();
}

/** 停止进程内轮询并主动让主；仅用于测试或受控关闭，重复调用安全。 */
export function stopP157Worker(): void {
  if (timer) clearInterval(timer);
  if (leaseTimer) clearInterval(leaseTimer);
  timer = null;
  leaseTimer = null;
  for (const controller of activeControllers) controller.abort();
  activeControllers.clear();
  void releaseWorkerLease(holderId);
  started = false;
}
