/**
 * P15.5 异步任务状态机回归（真库）。
 *
 * 覆盖需求 §28.4：pending/running/done/failed/cancelled、错误与重试可见、
 * 幂等不重复执行、取消只影响未完成任务、僵尸回收、尝试上限、跨 owner 隔离。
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
  createJob, claimJobWithAttempts, isCancelRequested, completeJob, failJob,
  cancelJob, reapStaleJobs, getJob, listJobs,
} = await import('../lib/p15/jobs.ts');
const { applyP13Migrations } = await import('../scripts/p13-migrate.mjs');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const other = crypto.randomUUID();

try {
  await client.connect();
  await applyP13Migrations(client);
  await client.query('insert into users (id, created_at) values ($1, now()), ($2, now())', [owner, other]);

  // 幂等创建：同键不重复执行。
  const idem = `p15-job-${crypto.randomUUID()}`;
  const j1 = await createJob({ ownerId: owner, jobType: 'review', idempotencyKey: idem, inputJson: { period: 'custom:x' } });
  assert(j1.created === true && j1.job.status === 'pending', '首次创建应为 pending');
  const j1b = await createJob({ ownerId: owner, jobType: 'review', idempotencyKey: idem });
  assert(j1b.created === false && j1b.job.id === j1.job.id, '同幂等键应返回既有任务');
  const count = (await client.query('select count(*)::int n from p15_jobs where owner_id=$1', [owner])).rows[0].n;
  assert(count === 1, '幂等创建不重复落库');
  ok('幂等执行：同键不重复创建任务、不重复扣费');

  // 领取：pending → running，尝试次数自增。
  const claimed = await claimJobWithAttempts(owner, j1.job.id);
  assert(claimed?.status === 'running' && claimed.attempts === 1, '领取后应 running、attempts=1');
  assert(claimed.leaseUntil !== null, '领取应设置租约');
  ok('领取任务：状态 pending → running，尝试次数自增');

  // 未完成才可取消：先取消，执行前检查应停止。
  assert((await isCancelRequested(owner, j1.job.id)) === false, '未请求取消时应继续执行');
  const cancelled = await cancelJob(owner, j1.job.id);
  assert(cancelled?.status === 'cancelled', '取消后状态 cancelled');
  assert((await isCancelRequested(owner, j1.job.id)) === true, '取消标志应阻止后续模型调用');
  ok('取消任务：未完成可取消，执行前检查点生效');

  // 完成后不可取消。
  const j2 = await createJob({ ownerId: owner, jobType: 'growth', idempotencyKey: `p15-job-${crypto.randomUUID()}` });
  await claimJobWithAttempts(owner, j2.job.id);
  const completed = await completeJob(owner, j2.job.id, crypto.randomUUID());
  assert(completed?.status === 'done', '完成应为 done');
  assert((await cancelJob(owner, j2.job.id)) === null, '已完成任务不可取消');
  ok('完成态不可取消：状态机不回退');

  // 失败重试：错误可见，回到 pending，直到上限停为 failed。
  const j3 = await createJob({ ownerId: owner, jobType: 'review', idempotencyKey: `p15-job-${crypto.randomUUID()}` });
  for (let i = 0; i < 3; i += 1) {
    await claimJobWithAttempts(owner, j3.job.id);
    await failJob(owner, j3.job.id, `第 ${i + 1} 次失败：模型超时`);
    // P15.7 起失败有指数退避；测试直接跳到下一次到期，不等待真实 15s/60s。
    await client.query("update p15_jobs set next_attempt_at=now() where id=$1", [j3.job.id]);
  }
  const failedJob = await getJob(owner, j3.job.id);
  assert(failedJob?.status === 'failed' && failedJob.attempts === 3, '三次失败后应为 failed');
  assert(failedJob.lastError.includes('模型超时'), '错误信息应可见');
  assert((await claimJobWithAttempts(owner, j3.job.id)) === null, '超过上限不再领取');
  ok('失败重试：错误可见，达到上限停为 failed，不再领取');

  // 僵尸回收：running 且租约超时 → pending。
  const j4 = await createJob({ ownerId: owner, jobType: 'topic_candidate', idempotencyKey: `p15-job-${crypto.randomUUID()}` });
  await claimJobWithAttempts(owner, j4.job.id);
  await client.query('update p15_jobs set lease_until = now() - interval \'2 minutes\' where id=$1', [j4.job.id]);
  const reaped = await reapStaleJobs();
  assert(reaped >= 1, '僵尸任务应被回收');
  const reapedJob = await getJob(owner, j4.job.id);
  assert(reapedJob?.status === 'pending', '回收后应回到 pending');
  ok(`僵尸回收：${reaped} 个任务从 running 重置为 pending`);

  // 跨 owner 隔离。
  assert((await getJob(other, j1.job.id)) === null, '跨 owner 不得读任务');
  assert((await cancelJob(other, j2.job.id)) === null, '跨 owner 不得取消任务');
  assert((await claimJobWithAttempts(other, j2.job.id)) === null, '跨 owner 不得领取任务');
  const otherList = await listJobs(other);
  assert(otherList.length === 0, '跨 owner 不得列出任务');
  ok('跨 owner 隔离：读写取消领取均拒绝');

} finally {
  await client.query('delete from p15_jobs where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from users where id in ($1,$2)', [owner, other]).catch(() => {});
  await client.end();
}

console.log(`\n[P15.5] ${passed} PASS / ${failed} FAIL`);
process.exit(failed ? 1 : 0);
