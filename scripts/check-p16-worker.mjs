/**
 * P16 阶段 2 后台可靠性回归（真库，不调真实模型）。
 *
 * 覆盖：数据库租约单主/续租/接管、来源事件 claim/retry/dead-letter/skip、
 * 过期租约回收、owner 并发上限原子化、批次事件完成后只消费本批次。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const {
  tryAcquireWorkerLease, renewWorkerLease, isWorkerLeaseHeld,
  releaseWorkerLease, getWorkerStatus,
} = await import('../lib/p157/worker-lease.ts');
const {
  claimSourceEvents, reconcileStaleSourceEvents, failSourceEvents,
  markSourceEventsProcessed, skipSourceEvents, SOURCE_EVENT_MAX_ATTEMPTS,
} = await import('../lib/p157/source-events.ts');
const { markSourceChanged } = await import('../lib/p157/sources.ts');
const {
  createJob, JobError, getJob, claimJobWithAttempts, completeJob,
} = await import('../lib/p15/jobs.ts');
const { createDailyEntry } = await import('../lib/repo/daily-entries.ts');
const { createReviewAtomic, listPartialReviews } = await import('../lib/repo/thought-reviews.ts');
const { generateReview, periodKeyOf } = await import('../lib/p15/review-service.ts');
const { executeP157Job } = await import('../lib/p157/job-handler.ts');
const { applyP13Migrations } = await import('../scripts/p13-migrate.mjs');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const holderA = crypto.randomUUID();
const holderB = crypto.randomUUID();

try {
  await client.connect();
  await applyP13Migrations(client);
  await client.query('insert into users (id, created_at) values ($1, now())', [owner]);

  /* ---------- 1. Worker 数据库租约单主 ---------- */
  await client.query(`update p157_worker_leases set lease_until = now() - interval '1 second' where lease_key='p157-worker'`);
  assert(await tryAcquireWorkerLease(holderA), 'A 应能抢到过期租约');
  assert(!(await tryAcquireWorkerLease(holderB)), '租约未到期时 B 不得抢主');
  assert(await isWorkerLeaseHeld(holderA) && !(await isWorkerLeaseHeld(holderB)), '只有 A 持有租约');
  assert(await renewWorkerLease(holderA), 'A 可续租');
  const status = await getWorkerStatus();
  assert(status.healthy && status.holderId === holderA, '状态 API 应显示真实持锁者');
  await releaseWorkerLease(holderA);
  assert(await tryAcquireWorkerLease(holderB), 'A 让主后 B 应可接管');
  await releaseWorkerLease(holderB);
  ok('Worker 租约：抢主、互斥、续租、让主后接管均真实生效');

  /* ---------- 2. 来源事件领取互斥与成功落地 ---------- */
  const { entry: daily } = await createDailyEntry(owner, {
    rawInput: 'P16 后台测试：客户续费是因为流程被看见，不是因为催得更紧。',
    requestKey: `p16-worker-${crypto.randomUUID()}`,
    localDate: '2026-12-10',
    timezone: 'Asia/Shanghai',
  });
  await markSourceChanged({
    ownerId: owner, sourceType: 'daily_entry', sourceId: daily.id, fingerprint: `fp-${crypto.randomUUID()}`,
  });
  const [firstClaim] = await claimSourceEvents(owner, 10);
  assert(Boolean(firstClaim), '应领取到一条 pending 事件');
  assert(firstClaim.attempts === 1, '领取时 attempts 应原子自增');
  assert((await claimSourceEvents(owner, 10)).length === 0, 'processing 事件不得被重复领取');
  await markSourceEventsProcessed(owner, [firstClaim.id], 'checkpoint:p16:1');
  const done = await client.query('select status, checkpoint_cursor from p157_source_events where id=$1', [firstClaim.id]);
  assert(done.rows[0]?.status === 'processed' && done.rows[0]?.checkpoint_cursor === 'checkpoint:p16:1', '事件应写入 processed 与 checkpoint');
  ok('来源事件：claim 互斥、attempts 自增、processed/checkpoint 落库');

  /* ---------- 3. 不可处理来源明确跳过 ---------- */
  await client.query(
    `insert into p157_source_events (owner_id, source_type, source_id, fingerprint, status)
     values ($1, 'daily_entry', $2, $3, 'pending')`,
    [owner, crypto.randomUUID(), `fp-missing-${crypto.randomUUID()}`],
  );
  const [invalid] = await claimSourceEvents(owner, 10);
  assert(Boolean(invalid), '应领取到不可处理事件');
  await skipSourceEvents(owner, [{ id: invalid.id, reason: '来源已删除' }]);
  const skipped = await client.query('select status, last_error from p157_source_events where id=$1', [invalid.id]);
  assert(skipped.rows[0]?.status === 'skipped' && skipped.rows[0]?.last_error === '来源已删除', '不可处理事件应明确 skipped');
  assert((await claimSourceEvents(owner, 10)).length === 0, 'skipped 事件不得继续占用队列');
  ok('来源事件：删除/不存在来源被 skipped，不再空转');

  /* ---------- 4. 失败重试、attempts 上限与过期回收 ---------- */
  await markSourceChanged({
    ownerId: owner, sourceType: 'daily_entry', sourceId: daily.id, fingerprint: `fp-retry-${crypto.randomUUID()}`,
  });
  const [retryEvent] = await claimSourceEvents(owner, 10);
  await failSourceEvents(owner, [retryEvent.id], '模型调用失败');
  const afterFail = await client.query('select status, attempts from p157_source_events where id=$1', [retryEvent.id]);
  assert(afterFail.rows[0]?.status === 'failed' && afterFail.rows[0]?.attempts === 1, '失败事件应回到 failed 且保留 attempts');
  const [reclaimed] = await claimSourceEvents(owner, 10);
  assert(reclaimed?.id === retryEvent.id && reclaimed.attempts === 2, 'failed 事件应可被再次领取');
  await markSourceEventsProcessed(owner, [reclaimed.id]);
  await client.query(
    `insert into p157_source_events (owner_id, source_type, source_id, fingerprint, status, attempts, lease_until)
     values ($1, 'daily_entry', $2, $3, 'processing', $4, now() - interval '1 minute')`,
    [owner, daily.id, `fp-stale-${crypto.randomUUID()}`, SOURCE_EVENT_MAX_ATTEMPTS],
  );
  const reconciled = await reconcileStaleSourceEvents();
  assert(reconciled.deadLettered >= 1, '尝试次数耗尽的过期 processing 事件应进 dead_letter');
  const dead = await client.query(
    `select status from p157_source_events where owner_id=$1 and status='dead_letter' order by created_at desc limit 1`,
    [owner],
  );
  assert(dead.rows[0]?.status === 'dead_letter', 'dead_letter 状态应真实落库');
  ok('来源事件：失败可重试、过期回收、超限进 dead-letter');

  /* ---------- 5. owner 并发上限原子化 ---------- */
  const capKey = `p16-cap-${crypto.randomUUID()}`;
  const j1 = await createJob({ ownerId: owner, jobType: 'review', idempotencyKey: `${capKey}-1`, maxActiveJobs: 2 });
  const j2 = await createJob({ ownerId: owner, jobType: 'review', idempotencyKey: `${capKey}-2`, maxActiveJobs: 2 });
  assert(j1.created && j2.created, '上限内任务应创建成功');
  let capped = false;
  try {
    await createJob({ ownerId: owner, jobType: 'review', idempotencyKey: `${capKey}-3`, maxActiveJobs: 2 });
  } catch (error) {
    capped = error instanceof JobError;
  }
  assert(capped, '超过 owner 上限必须被原子拒绝');
  const replay = await createJob({ ownerId: owner, jobType: 'review', idempotencyKey: `${capKey}-1`, maxActiveJobs: 2 });
  assert(!replay.created && replay.job.id === j1.job.id, '同幂等键重放仍返回既有任务');
  ok('任务并发：SQL 内原子限流，超限拒绝且幂等重放不重复建任务');

  /* ---------- 6. 批次事件完成后只消费本批次 ---------- */
  const { entry: entry2 } = await createDailyEntry(owner, {
    rawInput: 'P16 批次测试：客户真正买的是确定性，不是更多功能。',
    requestKey: `p16-batch-${crypto.randomUUID()}`,
    localDate: '2026-12-11',
    timezone: 'Asia/Shanghai',
  });
  await markSourceChanged({
    ownerId: owner, sourceType: 'daily_entry', sourceId: entry2.id, fingerprint: `fp-batch-${crypto.randomUUID()}`,
  });
  const [batchEvent] = await claimSourceEvents(owner, 10);
  const batchJob = await createJob({
    ownerId: owner,
    jobType: 'topic_discovery',
    idempotencyKey: `p16-batch-job-${crypto.randomUUID()}`,
    inputJson: {
      mode: 'rule', includeInsights: true, limitPerType: 12,
      sourceEventIds: [batchEvent.id], checkpointCursor: 'checkpoint:p16:batch',
    },
  });
  const claimedBatchJob = await claimJobWithAttempts(owner, batchJob.job.id);
  assert(Boolean(claimedBatchJob), '批次任务应可被 Worker 原子领取');
  const batchResult = await executeP157Job(claimedBatchJob, new AbortController().signal);
  await completeJob(owner, batchJob.job.id, batchResult.resultRef);
  const batchState = await client.query('select status, checkpoint_cursor from p157_source_events where id=$1', [batchEvent.id]);
  assert(batchState.rows[0]?.status === 'processed' && batchState.rows[0]?.checkpoint_cursor === 'checkpoint:p16:batch', '后台任务完成后应只消费本批次并写 checkpoint');
  const storedJob = await getJob(owner, batchJob.job.id);
  assert(storedJob?.status === 'done' && Boolean(storedJob.resultRef), '有真实执行器的任务应带结果引用进入 done');
  ok('增量任务：批次事件完成后写 checkpoint，任务状态与结果一致');

  /* ---------- 7. partial 回顾可恢复，不把半途失败当缓存 ---------- */
  const partialPeriod = periodKeyOf('2026-12-01', '2026-12-12', 'custom');
  const partialReview = await createReviewAtomic({
    ownerId: owner,
    periodKey: partialPeriod,
    scopeJson: { from: '2026-12-01', to: '2026-12-12' },
    sourceIds: [],
    sourceFingerprint: 'p16-partial-fingerprint',
    sourceVersions: [],
    configVersion: 'p15.1-rule-v1',
    modelName: '',
    promptVersion: '',
    status: 'partial',
  });
  assert((await listPartialReviews(owner)).some((r) => r.id === partialReview.id), 'partial 回顾应可被列出');
  const recovered = await generateReview(
    owner,
    { from: '2026-12-01', to: '2026-12-12' },
    partialPeriod,
  );
  assert(recovered.review.version > partialReview.version && recovered.review.status !== 'partial', '重试必须生成新版本并定稿，不能复用 partial 缓存');
  ok('回顾恢复：partial 不被当缓存，重试生成新版本且不覆盖历史');

  console.log(`\n[P16-WORKER] ${passed} PASS / ${failed} FAIL`);
} catch (error) {
  console.error('[P16-WORKER] 中断：', error instanceof Error ? error.message : String(error));
} finally {
  await client.end();
  if (failed > 0) process.exitCode = 1;
}
