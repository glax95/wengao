/**
 * UX-7.1 专项回归：真实 Postgres + 真实仓储/首轮服务，随机 UUID 临时数据，测后清理。
 *
 * 覆盖：pending 只执行一次；并发 CAS 只有一个成功；刷新/completed 不重跑；
 * 失败显式重试不重复插首句；dedupeKey 不重复插消息；无配置显示真实错误；
 * 过期 lease 可回收；老项目不补造首轮；跨 owner 被拒。
 * 不读写真实用户配置；模型调用用注入 fetch，不打真实网络。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
const secret = envText.match(/^SESSION_SECRET=(.*)$/m)?.[1]?.trim();
if (!secret) { console.error('FAIL: 无 SESSION_SECRET'); process.exit(1); }
process.env.SESSION_SECRET = secret;
// 明确强制无模型配置：测试用显式注入的 config 走成功路径，默认路径必须诚实降级。
process.env.LLM_KEYLESS_ENDPOINT = '';
process.env.LLM_KEYLESS_TOKEN = '';
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const client = new pg.Client({ connectionString: dbUrl });
await client.connect();

// 自包含：只应用纯追加迁移 0005，不跑全量 migrate（避免与本任务无关的旧迁移 checksum 阻塞）。
// 已应用则核对 checksum；这样做既不 reset，也不放宽任何迁移校验。
const migrationPath = path.resolve(process.cwd(), 'db/migrations/0005_ux7.sql');
const migrationSql = readFileSync(migrationPath, 'utf8');
const migrationChecksum = createHash('sha256').update(migrationSql).digest('hex');
await client.query('BEGIN');
try {
  await client.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`,
  );
  await client.query('SELECT pg_advisory_xact_lock($1)', [202612100001]);
  const applied = await client.query(
    'SELECT checksum FROM schema_migrations WHERE version = $1',
    ['0005_ux7'],
  );
  if (applied.rows.length > 0) {
    if (applied.rows[0].checksum !== migrationChecksum) {
      throw new Error('迁移 0005_ux7 的 checksum 与已应用记录不一致，已停止');
    }
    console.log('[check:ux7-first] 迁移 0005_ux7 已应用，checksum 一致');
  } else {
    await client.query(migrationSql);
    await client.query(
      'INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)',
      ['0005_ux7', migrationChecksum],
    );
    console.log('[check:ux7-first] 已应用迁移 0005_ux7');
  }
  await client.query('COMMIT');
} catch (err) {
  await client.query('ROLLBACK');
  await client.end();
  throw err;
}

const { appendMessage, listMessages } = await import('../lib/repo/conversation.ts');
const {
  ensureFirstRun,
  getFirstRun,
  firstOpeningDedupeKey,
  firstReplyDedupeKey,
  firstRunIdempotencyKey,
} = await import('../lib/repo/first-run.ts');
const { runFirstResponse } = await import('../lib/agent/first-response.ts');
const { resolveConfig } = await import('../lib/llm/client.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}
async function mustThrow(fn, msg) {
  let threw = false;
  try { await fn(); } catch { threw = true; }
  assert(threw, msg);
}

const config = resolveConfig({
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'ux7-test-key',
  model: 'ux7-test-model',
});
assert(config !== null, '测试模型配置解析成功');

const replyText = '你刚说的那件事，具体是在哪一步发生的？';
function fakeFetch(counter) {
  return async () => {
    counter.count += 1;
    return new Response(
      JSON.stringify({ choices: [{ message: { content: replyText } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
}

const owner = randomUUID();
const other = randomUUID();
const pSuccess = randomUUID();
const pConcurrent = randomUUID();
const pFailed = randomUUID();
const pStale = randomUUID();
const pLegacy = randomUUID();
const projects = [pSuccess, pConcurrent, pFailed, pStale, pLegacy];

try {
  for (const o of [owner, other]) {
    await client.query('insert into users (id, created_at) values ($1, now())', [o]);
  }
  for (const p of projects) {
    await client.query(
      'insert into projects (id, owner_id, title, created_at, updated_at) values ($1,$2,$3,now(),now())',
      [p, owner, 'UX-7.1 首轮测试稿'],
    );
  }

  // 1) pending 只执行一次；刷新/completed 不重跑；首句原样 + dedupeKey 不重复插。
  const opening = '我想写的是：第一次带团队做发布，事情为什么会失控。';
  const created = await ensureFirstRun({ ownerId: owner, projectId: pSuccess, openingText: opening });
  assert(
    created.status === 'pending'
      && created.openingText === opening
      && created.idempotencyKey === firstRunIdempotencyKey(pSuccess)
      && created.attempts === 0,
    'ensureFirstRun 落 pending 且原样保存首句',
  );
  const calls = { count: 0 };
  const fetchImpl = fakeFetch(calls);
  const first = await runFirstResponse({ ownerId: owner, projectId: pSuccess, config, fetchImpl });
  assert(first.executed && first.status === 'completed' && !first.degraded, '首轮成功完成');
  assert(calls.count === 1, '模型只调用一次');
  let msgs = await listMessages(owner, pSuccess);
  assert(msgs.length === 2, '首轮只落作者首句 + 一条主编回应');
  assert(
    msgs[0].content === opening && msgs[0].dedupeKey === firstOpeningDedupeKey(pSuccess)
      && msgs[0].source === 'user',
    '作者首句原样落库且带幂等键',
  );
  assert(msgs[1].content === replyText && msgs[1].dedupeKey === firstReplyDedupeKey(pSuccess), '主编回应落库');
  await appendMessage({
    ownerId: owner, projectId: pSuccess, role: 'user', source: 'user',
    content: '重复内容不应插入', dedupeKey: firstOpeningDedupeKey(pSuccess),
  });
  msgs = await listMessages(owner, pSuccess);
  assert(msgs.length === 2 && msgs[0].content === opening, '重复 dedupeKey 返回既有行，不重复插入');
  const refresh = await runFirstResponse({ ownerId: owner, projectId: pSuccess, config, fetchImpl });
  assert(!refresh.executed && refresh.status === 'completed' && calls.count === 1, 'completed 直接返回，不重跑');
  const refreshes = await Promise.all([
    runFirstResponse({ ownerId: owner, projectId: pSuccess, config, fetchImpl }),
    runFirstResponse({ ownerId: owner, projectId: pSuccess, config, fetchImpl }),
  ]);
  assert(refreshes.every((r) => !r.executed && r.status === 'completed') && calls.count === 1, '多标签刷新不重复执行');
  const doneRow = await getFirstRun(owner, pSuccess);
  assert(doneRow.status === 'completed' && doneRow.attempts === 1 && doneRow.error === '', '终态与尝试次数正确');
  ok('pending 只执行一次 + completed/刷新不重跑 + dedupeKey 不重复插消息');

  // 2) 并发抢占：同一 pending 只有一个 worker 真执行。
  const opening2 = '第二个项目：为什么会议开完没人记得决定。';
  await ensureFirstRun({ ownerId: owner, projectId: pConcurrent, openingText: opening2 });
  const calls2 = { count: 0 };
  const fetchImpl2 = fakeFetch(calls2);
  const race = await Promise.all([
    runFirstResponse({ ownerId: owner, projectId: pConcurrent, config, fetchImpl: fetchImpl2 }),
    runFirstResponse({ ownerId: owner, projectId: pConcurrent, config, fetchImpl: fetchImpl2 }),
  ]);
  assert(race.filter((r) => r.executed).length === 1, '并发 CAS 只有一个请求真正执行');
  assert(calls2.count === 1, '并发下模型只调用一次');
  const raceMsgs = await listMessages(owner, pConcurrent);
  assert(raceMsgs.length === 2, '并发下不重复落作者首句或回应');
  const raceRow = await getFirstRun(owner, pConcurrent);
  assert(raceRow.status === 'completed' && raceRow.attempts === 1, '并发后状态 completed、attempts=1');
  ok('并发 CAS：只有一个成功，消息与尝试次数不重复');

  // 3) 无配置：诚实降级 + failed；显式重试复用同一 idempotency_key，不重复插首句。
  const opening3 = '第三个项目：写给刚入职的人看的一本书。';
  await ensureFirstRun({ ownerId: owner, projectId: pFailed, openingText: opening3 });
  const noConfig = await runFirstResponse({ ownerId: owner, projectId: pFailed, config: null });
  assert(noConfig.status === 'failed' && noConfig.degraded, '无配置落 failed 且标记降级');
  assert(noConfig.error.includes('模型未配置'), '错误原因写明模型未配置');
  let failedMsgs = await listMessages(owner, pFailed);
  assert(failedMsgs.length === 2 && failedMsgs[1].role === 'system' && failedMsgs[1].source === 'ai', '降级消息标 system/ai');
  assert(failedMsgs[1].content.includes('模型未配置'), '降级说明展示真实原因，不伪造模型回复');
  const failedRow = await getFirstRun(owner, pFailed);
  assert(failedRow.status === 'failed' && failedRow.error.includes('模型未配置'), '状态行记录真实失败原因');
  const autoRetry = await runFirstResponse({ ownerId: owner, projectId: pFailed, config: null });
  assert(!autoRetry.executed && autoRetry.status === 'failed', 'failed 不自动重跑，需显式重试');
  const retried = await runFirstResponse({ ownerId: owner, projectId: pFailed, config: null, retry: true });
  assert(retried.executed && retried.status === 'failed' && retried.error.includes('模型未配置'), '显式重试再次诚实失败');
  failedMsgs = await listMessages(owner, pFailed);
  assert(failedMsgs.length === 2 && failedMsgs.filter((m) => m.role === 'user').length === 1, '重试不重复插首句与降级说明');
  const retriedRow = await getFirstRun(owner, pFailed);
  assert(
    retriedRow.attempts === 2 && retriedRow.idempotencyKey === failedRow.idempotencyKey
      && retriedRow.openingText === opening3,
    '重试复用 idempotency_key 与原始首句',
  );
  const calls3 = { count: 0 };
  const recovered = await runFirstResponse({
    ownerId: owner, projectId: pFailed, retry: true, config, fetchImpl: fakeFetch(calls3),
  });
  assert(recovered.executed && recovered.status === 'completed' && calls3.count === 1, '配置恢复后重试成功');
  failedMsgs = await listMessages(owner, pFailed);
  assert(failedMsgs.length === 3 && failedMsgs[2].content === replyText, '重试后真实回应落库且不覆盖历史降级说明');
  ok('无配置诚实降级 + failed 显式重试：原因真实、首句不重复、恢复后成功');

  // 4) 过期 lease 的 processing 可被再次抢占。
  const opening4 = '第四个项目：卡住的首次启动要能自己恢复。';
  await ensureFirstRun({ ownerId: owner, projectId: pStale, openingText: opening4 });
  await client.query(
    `update project_first_runs set status='processing', lease_until=now() - interval '1 minute', attempts=1, version=1 where project_id=$1`,
    [pStale],
  );
  const calls4 = { count: 0 };
  const stale = await runFirstResponse({ ownerId: owner, projectId: pStale, config, fetchImpl: fakeFetch(calls4) });
  assert(stale.executed && stale.status === 'completed', '过期租约被抢占并完成');
  const staleMsgs = await listMessages(owner, pStale);
  assert(staleMsgs.filter((m) => m.role === 'user').length === 1, '租约回收后首句仍只有一条');
  ok('过期 lease 可回收重试，首句不重复');

  // 5) 老项目无 first-run 行：不补造首轮；跨 owner 读写都被拒。
  const calls5 = { count: 0 };
  const legacy = await runFirstResponse({ ownerId: owner, projectId: pLegacy, config, fetchImpl: fakeFetch(calls5) });
  assert(!legacy.executed && legacy.status === 'none' && calls5.count === 0, '老项目不自动补首轮、不调模型');
  assert((await listMessages(owner, pLegacy)).length === 0, '老项目不落任何首轮消息');
  await mustThrow(
    () => runFirstResponse({ ownerId: other, projectId: pSuccess, config: null }),
    '跨 owner 触发首轮被拒',
  );
  await mustThrow(() => getFirstRun(other, pSuccess), '跨 owner 读状态被拒');
  ok('老项目不补造首轮 + owner 归属校验');

  // 6) 路由/页面接线静态核对（真实行为由上面的服务函数覆盖）。
  const routeSrc = readFileSync(path.resolve(process.cwd(), 'app/api/projects/[projectId]/first-response/route.ts'), 'utf8');
  assert(
    routeSrc.includes('requireOwnerId()') && routeSrc.includes('ownsProject(')
      && routeSrc.includes('runFirstResponse(') && routeSrc.includes('retry: parsed.data.retry === true'),
    '首轮路由含会话、归属校验、触发与显式重试分支',
  );
  const pageSrc = readFileSync(path.resolve(process.cwd(), 'app/studio/[id]/workbench/page.tsx'), 'utf8');
  assert(pageSrc.includes('getFirstRun(') && pageSrc.includes('retryFirstResponseAction.bind'), '工作台读状态并有重试入口');
  const actionSrc = readFileSync(path.resolve(process.cwd(), 'app/studio/actions.ts'), 'utf8');
  assert(actionSrc.includes('ensureFirstRun(') && actionSrc.includes('firstOpeningDedupeKey('), '建项目时持久化首轮状态与首句幂等键');
  ok('路由/工作台/Server Action 接线核对');

  console.log('check:ux7-first 全部通过（真实 Postgres，注入 fetch 不打真实网络）');
} finally {
  for (const table of [
    'project_first_runs', 'draft_adoptions', 'messages', 'agent_tasks', 'llm_calls',
    'project_revisions', 'interviews', 'audits', 'project_rules', 'rule_judgments',
  ]) {
    for (const projectId of projects) await client.query(`delete from ${table} where project_id = $1`, [projectId]);
  }
  for (const projectId of projects) await client.query('delete from projects where id = $1', [projectId]);
  for (const id of [owner, other]) await client.query('delete from llm_settings where owner_id = $1', [id]);
  for (const id of [owner, other]) await client.query('delete from users where id = $1', [id]);
  await client.end();
}
