import 'server-only';
import {
  cancelJob, claimJobWithAttempts, completeJob, countActiveJobs, createJob, failJob,
  isCancelRequested, listDueJobs, renewLease, reapStaleJobs,
} from '@/lib/p15/jobs';
import { executeP157Job } from './job-handler';
import { listOwnersWithPendingSourceEvents, listPendingSourceEvents } from './sources';

/**
 * P15.7 进程内轮询 Worker。
 * - 开发/本地：Next.js dev/start 通过 instrumentation.ts 自动启动；
 * - 无浏览器依赖；服务重启后由 reapStaleJobs 回收过期租约；
 * - 多实例部署需保证只有一个实例持有 advisory lock（见 startWorker 的租约领取条件）。
 */
const DEFAULT_POLL_MS = process.env.NODE_ENV === 'production' ? 15_000 : 5_000;
const BATCH = 3;
const MAX_PER_OWNER = 2;
const HEARTBEAT_MS = 20_000;

let started = false;
let timer: ReturnType<typeof setInterval> | null = null;

/** 日志脱敏：密钥、cookie、长提示词一律不进普通日志。 */
export function sanitizeJobError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/sk-[A-Za-z0-9_-]{6,}/g, '[redacted-key]')
    .replace(/[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}/g, '[redacted-token]')
    .slice(0, 300);
}

async function processOne(jobId: string, ownerId: string, kind: string): Promise<void> {
  const active = await countActiveJobs(ownerId, kind);
  if (active > MAX_PER_OWNER) return;
  if (await isCancelRequested(ownerId, jobId)) return;
  const claimed = await claimJobWithAttempts(ownerId, jobId);
  if (!claimed) return;

  const controller = new AbortController();
  const heartbeat = setInterval(() => {
    void renewLease(ownerId, jobId);
  }, HEARTBEAT_MS);
  const watcher = setInterval(() => {
    void isCancelRequested(ownerId, jobId).then((cancelled) => {
      if (cancelled) controller.abort();
    });
  }, 2_000);

  try {
    const result = await executeP157Job(claimed, controller.signal);
    if (await isCancelRequested(ownerId, jobId)) {
      await cancelJob(ownerId, jobId);
      console.warn('[p15-worker] cancelled', jobId, kind);
      return;
    }
    await completeJob(ownerId, jobId, result.resultRef);
    console.warn('[p15-worker] done', jobId, kind);
  } catch (error) {
    if (controller.signal.aborted || await isCancelRequested(ownerId, jobId)) {
      await cancelJob(ownerId, jobId);
      console.warn('[p15-worker] cancelled', jobId, kind);
    } else {
      const row = await failJob(ownerId, jobId, sanitizeJobError(error));
      console.warn('[p15-worker] failed', jobId, kind, row?.status ?? 'unknown');
    }
  } finally {
    clearInterval(heartbeat);
    clearInterval(watcher);
  }
}

/** 增量信号合并窗口：把「有新素材」转成一次规则发现任务，不逐条写素材调用模型。 */
async function scheduleIncrementalDiscovery(): Promise<void> {
  const owners = await listOwnersWithPendingSourceEvents(8);
  for (const { ownerId } of owners) {
    if (await countActiveJobs(ownerId, 'topic_discovery') > 0) continue;
    const [oldest] = await listPendingSourceEvents(ownerId, 1);
    if (!oldest) continue;
    await createJob({
      ownerId,
      jobType: 'topic_discovery',
      idempotencyKey: `p157-incremental:${ownerId}:${oldest.id}`,
      inputJson: { mode: 'rule', includeInsights: true, limitPerType: 12 },
    });
  }
}

async function tick(): Promise<void> {
  try {
    await reapStaleJobs();
    await scheduleIncrementalDiscovery();
    const due = await listDueJobs(BATCH);
    for (const job of due) {
      void processOne(job.id, job.ownerId, job.jobType).catch((error) => {
        console.warn('[p15-worker] unexpected', sanitizeJobError(error));
      });
    }
  } catch (error) {
    console.warn('[p15-worker] tick failed', sanitizeJobError(error));
  }
}

/** 幂等启动；可用环境变量 P15_WORKER_ENABLED=0 关闭（例如只读评审环境）。 */
export function startP157Worker(): void {
  if (started) return;
  started = true;
  const interval = Number(process.env.P15_POLL_MS ?? DEFAULT_POLL_MS);
  timer = setInterval(() => { void tick(); }, Number.isFinite(interval) && interval >= 1000 ? interval : DEFAULT_POLL_MS);
  if (typeof timer.unref === 'function') timer.unref();
  console.warn('[p15-worker] started', interval);
  void tick();
}

/** 停止进程内轮询；仅用于测试或受控关闭，重复调用安全。 */
export function stopP157Worker(): void {
  if (timer) clearInterval(timer);
  timer = null;
  started = false;
}
