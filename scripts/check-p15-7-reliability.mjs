/**
 * P15.7A 可靠性与一致性回归（真库，不调真实模型）。
 *
 * 覆盖：并发版本分配、历史版本隔离、洞察证据语义、反馈事务与幂等、
 * 任务领取/续租/取消/退避/重试/僵尸回收、异步回顾 job 写入、
 * 来源增量标记写入入口挂接。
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
  cancelJob, reapStaleJobs, getJob, listDueJobs, renewLease, retryJob, JOB_MAX_ATTEMPTS,
} = await import('../lib/p15/jobs.ts');
const {
  createReviewAtomic, getReviewVersion, setInsightFeedback, listInsightFeedback,
} = await import('../lib/repo/thought-reviews.ts');
const { generateReview, periodKeyOf } = await import('../lib/p15/review-service.ts');
const { executeP157Job } = await import('../lib/p157/job-handler.ts');
const { createDailyEntry } = await import('../lib/repo/daily-entries.ts');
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
const period = 'custom:2026-12-01:2026-12-14';

try {
  await client.connect();
  await applyP13Migrations(client);
  await client.query('insert into users (id, created_at) values ($1, now()), ($2, now())', [owner, other]);

  /* ---------- 1. 并发版本分配 ---------- */
  const concurrentPeriod = `custom:concurrent:${owner}`;
  const baseReview = {
    ownerId: owner,
    periodKey: concurrentPeriod,
    scopeJson: { from: '2026-12-01', to: '2026-12-14' },
    sourceIds: [],
    sourceVersions: [],
    configVersion: 'p157-test',
    modelName: '',
    promptVersion: '',
    status: 'done',
  };
  const [c1, c2] = await Promise.all([
    createReviewAtomic({ ...baseReview, sourceFingerprint: 'fp-a' }),
    createReviewAtomic({ ...baseReview, sourceFingerprint: 'fp-b' }),
  ]);
  const versions = [c1.version, c2.version].sort((a, b) => a - b);
  assert(versions[0] === 1 && versions[1] === 2, '并发创建应得到版本 1 和 2');
  const versionRows = await client.query(
    'select version from thought_reviews where owner_id=$1 and period_key=$2 order by version',
    [owner, concurrentPeriod],
  );
  assert(versionRows.rows.length === 2, '并发创建不得覆盖旧版本');
  ok('并发版本分配：咨询锁保护下版本连续、旧版不丢');

  /* ---------- 2. 历史版本读取与 owner 隔离 ---------- */
  const first = await getReviewVersion(owner, concurrentPeriod, 1);
  const wrongOwner = await getReviewVersion(other, concurrentPeriod, 1);
  assert(first?.review.version === 1 && wrongOwner === null, '历史版本只能由本人读取');
  ok('历史版本读取：指定版本可取、跨 owner 拒绝');

  /* ---------- 3. 创建来源并生成回顾 ---------- */
  const e1 = await createDailyEntry(owner, {
    rawInput: '协作机制流程一直不顺，之前以为是人手不够。',
    requestKey: `p157-e1-${crypto.randomUUID()}`,
    localDate: '2026-12-03',
    timezone: 'Asia/Shanghai',
  });
  await createDailyEntry(owner, {
    rawInput: '协作机制真正的障碍是流程没变，但是大家还在用老办法。',
    requestKey: `p157-e2-${crypto.randomUUID()}`,
    localDate: '2026-12-11',
    timezone: 'Asia/Shanghai',
  });
  const sourceEvents = await client.query(
    'select id from p157_source_events where owner_id=$1 and source_type=$2 and source_id=$3',
    [owner, 'daily_entry', e1.entry.id],
  );
  assert(sourceEvents.rows.length === 1, '记一笔写入应打增量标记');
  ok('来源增量标记：真实写入入口已挂接，不逐条调用模型');

  const review = await generateReview(owner, { from: '2026-12-01', to: '2026-12-14' }, period, { mode: 'rule' });
  assert(review.created === true && review.insights.length > 0, '规则回顾应产出洞察');
  assert(review.review.sourceCount === review.review.sourceIds.length && review.review.sourceCount > 0, '来源计数应与真实来源一致');
  ok('回顾来源计数：source_count 来自真实 sourceIds');

  /* ---------- 4. 洞察统一证据语义 ---------- */
  const layers = new Set(review.insights.map((i) => i.layer));
  const kinds = new Set(review.insights.map((i) => i.evidenceKind));
  assert(review.insights.every((i) => Array.isArray(i.evidenceRefs) && i.evidenceRefs.length > 0), '每条洞察必须关联来源');
  assert([...layers].every((l) => l === 'observation' || l === 'interpretation'), 'layer 只能是观察或解释');
  assert([...kinds].every((k) => k === 'direct' || k === 'context' || k === 'hypothesis'), 'evidenceKind 值域合法');
  ok('洞察证据语义：来源必填，layer/evidenceKind 均为受控枚举');

  /* ---------- 5. 反馈与状态同事务 ---------- */
  const insight = review.insights[0];
  const requestKey = `p157-fb-${crypto.randomUUID()}`;
  const fb1 = await setInsightFeedback({
    ownerId: owner, insightId: insight.id, verdict: 'corrected', note: '这不是长期判断', requestKey,
  });
  assert(fb1?.insight.authorStatus === 'corrected' && fb1.reused === false, '首次反馈应更新状态并落事件');
  const eventsAfterFirst = await listInsightFeedback(owner, insight.id);
  assert(eventsAfterFirst.length === 1 && eventsAfterFirst[0].toStatus === 'corrected', '反馈事件应落库');
  ok('作者反馈事务：状态更新与事件同时落库');

  /* ---------- 6. 反馈幂等 ---------- */
  const fb2 = await setInsightFeedback({
    ownerId: owner, insightId: insight.id, verdict: 'corrected', note: '这不是长期判断', requestKey,
  });
  assert(fb2?.reused === true, '重复点击应复用首次事件');
  const eventsAfterSecond = await listInsightFeedback(owner, insight.id);
  assert(eventsAfterSecond.length === 1, '重复反馈不得追加重复事件');
  ok('作者反馈幂等：同一 request_key 只有一条事件');

  /* ---------- 7. 跨 owner 反馈拒绝且原文不动 ---------- */
  const cross = await setInsightFeedback({ ownerId: other, insightId: insight.id, verdict: 'accepted' });
  assert(cross === null, '跨 owner 不得反馈他人洞察');
  const rawCheck = await client.query('select raw_input from daily_entries where id=$1', [e1.entry.id]);
  assert(rawCheck.rows[0].raw_input.includes('协作机制'), '反馈不得改写原始记录');
  ok('owner 隔离与原文保护：越权反馈拒绝、原文不变');

  /* ---------- 8. 任务到期领取 ---------- */
  const jDue = await createJob({ ownerId: owner, jobType: 'review', idempotencyKey: `p157-job-${crypto.randomUUID()}` });
  const due = await listDueJobs(50);
  assert(due.some((j) => j.id === jDue.job.id), '到期任务应进入 Worker 领取列表');
  const claimed = await claimJobWithAttempts(owner, jDue.job.id);
  assert(claimed?.status === 'running' && claimed.attempts === 1, '领取后应 running 且 attempts=1');
  ok('任务领取：listDueJobs → claimJobWithAttempts 状态正确');

  /* ---------- 9. 续租与取消 ---------- */
  const beforeLease = claimed.leaseUntil.getTime();
  assert((await renewLease(owner, jDue.job.id)) === true, 'running 任务应可续租');
  const afterLease = (await getJob(owner, jDue.job.id)).leaseUntil.getTime();
  assert(afterLease >= beforeLease, '续租不应缩短租约');
  assert((await cancelJob(owner, jDue.job.id))?.status === 'cancelled', '未完成任务应可取消');
  assert((await isCancelRequested(owner, jDue.job.id)) === true, '取消标志应阻止后续执行');
  assert((await renewLease(owner, jDue.job.id)) === false, '取消后不得继续续租');
  assert((await completeJob(owner, jDue.job.id, crypto.randomUUID())) === null, '取消后完成不得覆盖为 done');
  assert((await failJob(owner, jDue.job.id, 'late failure')) === null, '取消后失败写入不得覆盖取消态');
  assert((await getJob(owner, jDue.job.id))?.status === 'cancelled', '取消态不应被失败竞态改写');
  ok('续租与取消：心跳可续、取消后不再续租也不回写结果或失败态');

  /* ---------- 10. 失败退避与主动重试 ---------- */
  const jFail = await createJob({ ownerId: owner, jobType: 'review', idempotencyKey: `p157-job-${crypto.randomUUID()}` });
  for (let attempt = 1; attempt <= JOB_MAX_ATTEMPTS; attempt += 1) {
    await claimJobWithAttempts(owner, jFail.job.id);
    await failJob(owner, jFail.job.id, `模拟失败 ${attempt}`);
    if (attempt < JOB_MAX_ATTEMPTS) {
      await client.query('update p15_jobs set next_attempt_at=now() where id=$1', [jFail.job.id]);
    }
  }
  const failed = await getJob(owner, jFail.job.id);
  assert(failed?.status === 'failed' && failed.attempts === JOB_MAX_ATTEMPTS, '达到尝试上限应停为 failed');
  assert(failed.lastError.includes('模拟失败'), '失败原因应可见');
  const retried = await retryJob(owner, jFail.job.id);
  assert(retried?.status === 'pending' && retried.attempts === 0 && retried.lastError === '', '主动重试应清空错误与退避');
  ok('失败退避与重试：上限停 failed，作者可主动重试');

  /* ---------- 11. 僵尸回收与完成态保护 ---------- */
  const jStale = await createJob({ ownerId: owner, jobType: 'review', idempotencyKey: `p157-job-${crypto.randomUUID()}` });
  await claimJobWithAttempts(owner, jStale.job.id);
  await client.query("update p15_jobs set lease_until=now() - interval '2 minutes' where id=$1", [jStale.job.id]);
  assert((await reapStaleJobs()) >= 1, '租约超时的 running 应被回收');
  assert((await getJob(owner, jStale.job.id))?.status === 'pending', '回收后应回到 pending');
  const jDone = await createJob({ ownerId: owner, jobType: 'review', idempotencyKey: `p157-job-${crypto.randomUUID()}` });
  await claimJobWithAttempts(owner, jDone.job.id);
  assert((await completeJob(owner, jDone.job.id, crypto.randomUUID()))?.status === 'done', '完成任务应为 done');
  assert((await cancelJob(owner, jDone.job.id)) === null, 'done 不可取消');
  const jExhausted = await createJob({ ownerId: owner, jobType: 'review', idempotencyKey: `p157-job-${crypto.randomUUID()}` });
  await claimJobWithAttempts(owner, jExhausted.job.id);
  await failJob(owner, jExhausted.job.id, '模拟耗尽');
  // 直接构造「尝试次数已耗尽但租约超时」的僵尸：不能回到永远领不到的 pending。
  await client.query(
    "update p15_jobs set status='running', attempts=$2, lease_until=now() - interval '2 minutes' where id=$1",
    [jExhausted.job.id, JOB_MAX_ATTEMPTS],
  );
  await reapStaleJobs();
  assert((await getJob(owner, jExhausted.job.id))?.status === 'failed', '耗尽尝试次数的僵尸应停为 failed');
  ok('僵尸回收闭环：耗尽次数的僵尸不会回到不可领取的 pending');

  /* ---------- 12. 异步回顾任务真实执行 ---------- */
  const asyncJob = await createJob({
    ownerId: owner,
    jobType: 'review',
    idempotencyKey: `p157-async-${crypto.randomUUID()}`,
    inputJson: {
      from: '2026-12-01', to: '2026-12-14', granularity: 'custom', mode: 'rule', force: true,
    },
  });
  assert((await claimJobWithAttempts(owner, asyncJob.job.id))?.status === 'running', '异步回顾任务应能被领取');
  const executed = await executeP157Job(await getJob(owner, asyncJob.job.id), new AbortController().signal);
  assert(executed.resultRef, '执行器应返回 review id');
  assert((await completeJob(owner, asyncJob.job.id, executed.resultRef))?.status === 'done', '执行完成应写 done');
  const asyncReview = await client.query(
    'select id, job_id, source_count, status from thought_reviews where id=$1', [executed.resultRef],
  );
  assert(asyncReview.rows[0]?.job_id === asyncJob.job.id, 'review 应回指真实 jobId');
  assert(asyncReview.rows[0]?.status === 'done', '异步回顾应为 done');
  ok('异步回顾任务：job → 执行器 → review，jobId 与来源数可追溯');

  /* ---------- 13. 无来源降级也记录 jobId ---------- */
  const emptyJobId = crypto.randomUUID();
  const empty = await generateReview(
    owner, { from: '2030-01-01', to: '2030-01-07' }, periodKeyOf('2030-01-01', '2030-01-07', 'custom'),
    { mode: 'rule', jobId: emptyJobId },
  );
  assert(empty.review.status === 'degraded' && empty.review.jobId === emptyJobId, '无来源降级也应绑定 jobId');
  ok('无来源降级：如实标注 degraded，不编造洞察');

} finally {
  await client.query('delete from p157_source_events where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from habit_activities where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from insight_feedback_events where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from thought_insights where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from thought_reviews where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from p15_jobs where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from daily_entries where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from users where id in ($1,$2)', [owner, other]).catch(() => {});
  await client.end();
}

console.log(`\n[P15.7A] ${passed} PASS / ${failed} FAIL`);
process.exit(failed ? 1 : 0);
