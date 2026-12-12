/**
 * P8.10 turnId 全链路联查回归（真库）。
 * 覆盖：一个 turnId 串起消息/任务/快照/交接/模型调用/思想对象六段；
 *       跨 owner 隔离查不到；联查结果只含安全元数据，不含正文/Prompt/密钥/凭据。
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
const { traceByTurnId } = await import('../lib/repo/trace.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const attacker = crypto.randomUUID();
const project = crypto.randomUUID();
const turnId = crypto.randomUUID();
const secretMarker = 'SUPER_SECRET_API_KEY_SHOULD_NEVER_APPEAR';

await client.connect();
try {
  await client.query(`insert into users (id) values ($1),($2)`, [owner, attacker]);
  await client.query(`insert into projects (id, owner_id, title) values ($1,$2,'追踪测试稿')`, [project, owner]);

  const msgId = crypto.randomUUID();
  const taskId = crypto.randomUUID();
  const snapId = crypto.randomUUID();
  const handoffId = crypto.randomUUID();
  const callId = crypto.randomUUID();
  const ideaId = crypto.randomUUID();

  await client.query(
    `insert into messages (id, project_id, owner_id, role, source, content, turn_id) values ($1,$2,$3,'user','user',$4,$5)`,
    [msgId, project, owner, `含密钥 ${secretMarker} 的用户正文`, turnId],
  );
  await client.query(
    `insert into agent_tasks (id, project_id, owner_id, agent_role, status, turn_id) values ($1,$2,$3,'writing-editor','done',$4)`,
    [taskId, project, owner, turnId],
  );
  await client.query(
    `insert into writing_context_snapshots (id, project_id, owner_id, stage, context_hash, payload, turn_id) values ($1,$2,$3,'draft','hash','{}'::jsonb,$4)`,
    [snapId, project, owner, turnId],
  );
  await client.query(
    `insert into agent_handoffs (id, project_id, owner_id, task_id, from_role, to_role, intent, payload, turn_id) values ($1,$2,$3,$4,'editor-in-chief','writing-editor','draft','{}'::jsonb,$5)`,
    [handoffId, project, owner, taskId, turnId],
  );
  await client.query(
    `insert into llm_calls (id, project_id, owner_id, purpose, provider, model, prompt_hash, status, attempt, turn_id) values ($1,$2,$3,'draft','keyless','m',$4,'success',1,$5)`,
    [callId, project, owner, `含密钥 ${secretMarker} 的 prompt hash`, turnId],
  );
  await client.query(
    `insert into idea_cards (id, project_id, owner_id, tag, content, source, turn_id) values ($1,$2,$3,'观点',$4,'user',$5)`,
    [ideaId, project, owner, `含密钥 ${secretMarker} 的思想卡`, turnId],
  );

  // 跨 owner 同 turnId 的一条消息：不应被合法 owner 的联查看到
  const foreignMsg = crypto.randomUUID();
  await client.query(
    `insert into messages (id, project_id, owner_id, role, source, content, turn_id) values ($1,$2,$3,'user','user','other',$4)`,
    [foreignMsg, project, attacker, turnId],
  );

  // 1) 六段全链路
  const trace = await traceByTurnId(owner, turnId);
  assert(trace.messages.length === 1 && trace.messages[0].id === msgId, '应查出 1 条本轮消息');
  assert(trace.tasks.length === 1 && trace.tasks[0].id === taskId, '应查出 1 条本轮任务');
  assert(trace.snapshots.length === 1 && trace.snapshots[0].id === snapId, '应查出 1 条本轮快照');
  assert(trace.handoffs.length === 1 && trace.handoffs[0].id === handoffId, '应查出 1 条本轮交接');
  assert(trace.llmCalls.length === 1 && trace.llmCalls[0].id === callId, '应查出 1 条本轮模型调用');
  assert(trace.ideas.length === 1 && trace.ideas[0].id === ideaId, '应查出 1 条本轮思想对象');
  ok('turnId 联查：消息/任务/快照/交接/模型调用/思想对象六段齐全');

  // 2) 跨 owner 隔离：合法 owner 看不到攻击者的消息
  assert(!trace.messages.some((m) => m.id === foreignMsg), '合法 owner 联查不得含跨 owner 消息');
  const attackerTrace = await traceByTurnId(attacker, turnId);
  assert(attackerTrace.messages.length === 1 && attackerTrace.messages[0].id === foreignMsg, '跨 owner 只查到自己的那条');
  assert(attackerTrace.tasks.length === 0 && attackerTrace.llmCalls.length === 0, '跨 owner 查不到别人的任务/模型调用');
  ok('turnId 联查：按 ownerId 严格隔离');

  // 3) 只含安全元数据：序列化后不得出现正文/Prompt/密钥
  const serialized = JSON.stringify(trace);
  assert(!serialized.includes(secretMarker), '联查结果不得含明文密钥或正文片段');
  assert(!serialized.includes('含密钥'), '联查结果不得含消息正文');
  assert(!serialized.includes('prompt'), '联查结果不得含完整 Prompt');
  assert(!serialized.includes('cookie') && !serialized.includes('SESSION_SECRET'), '联查结果不得含 cookie/会话密钥');
  ok('turnId 联查：只返回 id 与安全元数据，无正文/密钥/Prompt');

  // 4) 审计字段齐全：模型调用含 status/attempts/errorKind，任务含 status/errorKind
  const call = trace.llmCalls[0];
  assert(call.status === 'success' && call.attempts === 1 && call.errorKind === null, '模型调用审计字段应齐全');
  assert(trace.tasks[0].status === 'done' && trace.tasks[0].errorKind === null, '任务终态审计字段应齐全');
  ok('turnId 联查：状态/重试次数/失败类别等可还原');

  console.log('ALL PASS: P8.10 turnId 全链路联查回归通过');
} finally {
  await client.query('delete from messages where turn_id=$1', [turnId]);
  await client.query('delete from agent_handoffs where turn_id=$1', [turnId]);
  await client.query('delete from llm_calls where turn_id=$1', [turnId]);
  await client.query('delete from idea_cards where turn_id=$1', [turnId]);
  await client.query('delete from writing_context_snapshots where turn_id=$1', [turnId]);
  await client.query('delete from agent_tasks where turn_id=$1', [turnId]);
  for (const o of [owner, attacker]) {
    await client.query('delete from projects where owner_id=$1', [o]);
    await client.query('delete from users where id=$1', [o]);
  }
  await client.end();
}
