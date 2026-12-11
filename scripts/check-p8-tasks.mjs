/**
 * P8.2 Agent 任务终态与僵尸回收回归（真库）。
 * 覆盖：创建即写活动时间戳、状态机合法/非法迁移、CAS 并发唯一、
 *       finishedAt/errorKind 落库、僵尸只标失败不重放、取消不记成功、
 *       runTurn 真实降级与取消后用户原话仍可读、任务必进终态。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const { applyP8Migrations } = await import('./p8-migrate.mjs');
const {
  createAgentTask, finishAgentTask, getAgentTask, transitionAgentTask,
  heartbeatAgentTask, reclaimStaleTasks, listMessages,
} = await import('../lib/repo/conversation.ts');
const { runTurn } = await import('../lib/agent/orchestrator.ts');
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

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const project = crypto.randomUUID();

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body), json: async () => body };
}

async function makeTask(role = 'thought-coach') {
  const t = await createAgentTask({ ownerId: owner, projectId: project, agentRole: role });
  return t;
}

try {
  await client.connect();
  await applyP8Migrations(client);
  await client.query('insert into users (id, created_at) values ($1, now())', [owner]);
  await client.query(
    `insert into projects (id, owner_id, title, created_at, updated_at) values ($1,$2,$3,now(),now())`,
    [project, owner, '任务测试'],
  );

  // 1) 创建即写 startedAt/heartbeatAt，status=running。
  {
    const t = await makeTask();
    assert(t.status === 'running' && t.startedAt && t.heartbeatAt, '任务创建应写 running + 活动时间戳');
    ok('任务创建：running + startedAt/heartbeatAt');
  }

  // 2) 合法迁移 running→done：finishedAt 写入、errorKind 空。
  {
    const t = await makeTask();
    const done = await finishAgentTask({
      ownerId: owner, projectId: project, taskId: t.id, expectedVersion: t.version, status: 'done',
    });
    assert(done.status === 'done' && done.finishedAt && done.version === t.version + 1, 'done 应写 finishedAt 且版本自增');
    ok('合法迁移：running→done 写 finishedAt');
  }

  // 3) 失败迁移 running→failed 带 errorKind 与安全摘要。
  {
    const t = await makeTask();
    const failed = await finishAgentTask({
      ownerId: owner, projectId: project, taskId: t.id, expectedVersion: t.version,
      status: 'failed', errorKind: 'handler', error: '本轮处理中断，请重试。',
    });
    assert(failed.status === 'failed' && failed.errorKind === 'handler' && failed.finishedAt && failed.error, 'failed 应写类别/摘要/结束时间');
    ok('失败迁移：running→failed 写 errorKind + 摘要 + finishedAt');
  }

  // 4) 非法迁移：终态不可重开；running 不可直接到 pending。
  {
    const t = await makeTask();
    const done = await finishAgentTask({ ownerId: owner, projectId: project, taskId: t.id, expectedVersion: t.version, status: 'done' });
    await mustThrow(
      () => transitionAgentTask({ ownerId: owner, projectId: project, taskId: t.id, expectedVersion: done.version, status: 'running' }),
      'done 是不可重开的终态',
    );
    const t2 = await makeTask();
    await mustThrow(
      () => transitionAgentTask({ ownerId: owner, projectId: project, taskId: t2.id, expectedVersion: t2.version, status: 'pending' }),
      'running 不允许退回 pending',
    );
    ok('状态机守卫：终态不可重开、禁止非法回退');
  }

  // 5) 并发结束同一任务：CAS 下只有一个成功。
  {
    const t = await makeTask();
    const results = await Promise.allSettled([
      finishAgentTask({ ownerId: owner, projectId: project, taskId: t.id, expectedVersion: t.version, status: 'done' }),
      finishAgentTask({ ownerId: owner, projectId: project, taskId: t.id, expectedVersion: t.version, status: 'failed', errorKind: 'race' }),
    ]);
    const win = results.filter((r) => r.status === 'fulfilled').length;
    assert(win === 1, `并发结束同一任务应恰好 1 个成功，实测 ${win}`);
    ok('并发 CAS：同一任务只有一个终态迁移成功');
  }

  // 6) 心跳只更新活动时间、不改状态、不递增版本。
  {
    const t = await makeTask();
    const okBeat = await heartbeatAgentTask(owner, project, t.id);
    const after = await getAgentTask(owner, project, t.id);
    assert(okBeat === true && after.status === 'running' && after.version === t.version, '心跳不应改状态或版本');
    await finishAgentTask({ ownerId: owner, projectId: project, taskId: t.id, expectedVersion: t.version, status: 'done' });
    const afterDone = await heartbeatAgentTask(owner, project, t.id);
    assert(afterDone === false, '已终态任务不应再写心跳');
    ok('心跳：只更新 running 任务的活动时间');
  }

  // 7) 僵尸回收：只处理 running + heartbeat 超时，标 failed/stale；已终态不受影响；不重放 LLM。
  {
    const zombie = await makeTask('writing-editor');
    await client.query('update agent_tasks set heartbeat_at = now() - interval \'20 minutes\' where id=$1', [zombie.id]);
    const healthy = await makeTask();
    const doneTask = await makeTask();
    await finishAgentTask({ ownerId: owner, projectId: project, taskId: doneTask.id, expectedVersion: doneTask.version, status: 'done' });
    const beforeCalls = (await client.query('select count(*)::int as n from llm_calls where owner_id=$1', [owner])).rows[0].n;
    const r = await reclaimStaleTasks(15 * 60 * 1000, new Date());
    const z = await getAgentTask(owner, project, zombie.id);
    const h = await getAgentTask(owner, project, healthy.id);
    const d = await getAgentTask(owner, project, doneTask.id);
    const afterCalls = (await client.query('select count(*)::int as n from llm_calls where owner_id=$1', [owner])).rows[0].n;
    assert(r.reclaimed >= 1 && z.status === 'failed' && z.errorKind === 'stale' && z.finishedAt, '僵尸任务应标 failed/stale');
    assert(h.status === 'running', '健康 running 任务不应被误伤');
    assert(d.status === 'done', '已终态任务不应被改');
    assert(afterCalls === beforeCalls, '僵尸回收绝不重新调用 LLM');
    ok('僵尸回收：只标超时 running 为 failed/stale，不动健康/终态，不重放模型');
  }

  // 8) runTurn 真实降级场景（fetch 抛错 → invokeModel 降级）任务仍进终态，作者原话保留。
  {
    const keyless = resolveConfig({ env: { LLM_KEYLESS_ENDPOINT: 'https://gw.example/v1', LLM_KEYLESS_TOKEN: 't' } });
    const throwingFetch = async () => { throw new Error('模拟网络中断'); };
    const res = await runTurn({
      ownerId: owner, projectId: project, text: '帮我起草一段关于坚持的观点',
      config: keyless, fetchImpl: throwingFetch, maxAttempts: undefined,
    });
    const hist = await listMessages(owner, project);
    const userMsg = hist.find((m) => m.content.includes('坚持') && m.role === 'user' && m.source === 'user');
    assert(res.degraded === true, '模型失败应诚实降级，不伪造');
    assert(userMsg, '作者原话在降级后仍可读');
    // 取该轮任务：按 input.intent 关联，最后创建的任务必为终态
    const tasks = await client.query(
      'select status, finished_at, error_kind from agent_tasks where owner_id=$1 and project_id=$2 order by created_at desc limit 1',
      [owner, project],
    );
    const last = tasks.rows[0];
    assert(['done', 'failed', 'cancelled'].includes(last.status) && last.finished_at, `降级轮任务必须终态，实测 ${last?.status}`);
    ok('runTurn 降级：任务进终态 + 作者原话保留');
  }

  // 9) 取消：AbortController 预取消，任务标 cancelled，不记成功。
  {
    const controller = new AbortController();
    controller.abort();
    const keyless = resolveConfig({ env: { LLM_KEYLESS_ENDPOINT: 'https://gw.example/v1', LLM_KEYLESS_TOKEN: 't' } });
    await runTurn({
      ownerId: owner, projectId: project, text: '取消场景的一段观点陈述',
      config: keyless, signal: controller.signal,
      fetchImpl: async () => jsonResponse({ choices: [{ message: { content: '不该被用' } }] }),
    });
    const tasks = await client.query(
      `select status, finished_at from agent_tasks where owner_id=$1 and project_id=$2
       and input->>'intent' is not null order by created_at desc limit 1`,
      [owner, project],
    );
    const last = tasks.rows[0];
    assert(last.status === 'cancelled' && last.finished_at, `取消任务应标 cancelled，实测 ${last.status}`);
    ok('取消：任务标 cancelled，不记为 done');
  }

  console.log('ALL PASS: P8.2 任务终态与僵尸回收回归通过');
} finally {
  await client.query('delete from llm_calls where owner_id=$1', [owner]);
  await client.query('delete from agent_tasks where owner_id=$1', [owner]);
  await client.query('delete from messages where owner_id=$1', [owner]);
  await client.query('delete from idea_cards where owner_id=$1', [owner]);
  await client.query('delete from writing_context_snapshots where owner_id=$1', [owner]);
  await client.query('delete from agent_handoffs where owner_id=$1', [owner]);
  await client.query('delete from projects where owner_id=$1', [owner]);
  await client.query('delete from users where id=$1', [owner]);
  await client.end();
}
