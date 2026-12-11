/**
 * P8.3 服务端幂等回归（真库）。
 * 覆盖：同 key 连续/并发只建一条业务执行、同 key 不同内容 409、不同 key 相同文本独立、
 *       原 key 重试返回原结果/in_progress、清理保留业务数据、请求摘要覆盖三要素。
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
  beginChatOperation, finishChatOperation, chatRequestHash,
} = await import('../lib/agent/chat-idempotency.ts');
const { startOperation, getOperation, settleOperation, cleanupIdempotency } =
  await import('../lib/repo/idempotency.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const project = '00000000-0000-4000-8000-000000000001';

try {
  await client.connect();
  await applyP8Migrations(client);
  await client.query('insert into users (id, created_at) values ($1, now())', [owner]);

  const base = { ownerId: owner, projectId: project, text: '同一个幂等键的正文' };

  // 1) 同 key 连续 3 次：第一次 proceed，后两次 duplicate 且摘要一致。
  {
    const key = crypto.randomUUID();
    const a = await beginChatOperation({ ...base, key });
    assert(a.decision === 'proceed', '首次应 proceed');
    await finishChatOperation({ id: a.outcome.record.id, status: 'done', taskId: null, messageIds: ['m1', 'm2'] });
    const b = await beginChatOperation({ ...base, key });
    const c = await beginChatOperation({ ...base, key });
    assert(b.decision === 'replay' && c.decision === 'replay', '同 key 重复应 replay');
    assert(b.messageIds.join(',') === 'm1,m2', 'replay 应带回原结果引用');
    const count = (await client.query(
      'select count(*)::int as n from idempotency_operations where owner_id=$1 and op_key=$2', [owner, key],
    )).rows[0].n;
    assert(count === 1, `同 key 连续 3 次应只有 1 条记录，实测 ${count}`);
    ok('同 key 连续提交：只建一条记录，重复请求 replay 原结果');
  }

  // 2) 并发同 key：只有一个 proceed，其余 duplicate/in_progress，不重复执行。
  {
    const key = crypto.randomUUID();
    const results = await Promise.all(
      Array.from({ length: 6 }, () => beginChatOperation({ ...base, key })),
    );
    const proceed = results.filter((r) => r.decision === 'proceed').length;
    const rest = results.filter((r) => r.decision !== 'proceed').length;
    assert(proceed === 1 && rest === 5, `并发同 key 应恰好 1 个 proceed，实测 proceed=${proceed}`);
    ok('并发同 key：数据库唯一约束保证只有一个执行实例');
  }

  // 3) 同 key 不同内容：conflict，不复用旧结果也不执行。
  {
    const key = crypto.randomUUID();
    await beginChatOperation({ ...base, key });
    const conflict = await beginChatOperation({ ...base, key, text: '完全不同的一段正文' });
    assert(conflict.decision === 'conflict', '同 key 不同内容应 conflict');
    const rec = await getOperation(owner, 'chat', key);
    assert(rec.status === 'in_progress', '冲突不应推进原记录状态');
    ok('同 key 不同内容：conflict 且不复用、不执行');
  }

  // 4) 不同 key 相同文本：两次独立 proceed。
  {
    const k1 = crypto.randomUUID();
    const k2 = crypto.randomUUID();
    const r1 = await beginChatOperation({ ...base, key: k1 });
    const r2 = await beginChatOperation({ ...base, key: k2 });
    assert(r1.decision === 'proceed' && r2.decision === 'proceed', '不同 key 相同文本应两次独立执行');
    ok('不同 key 相同文本：允许两次独立操作');
  }

  // 5) in_progress 重试返回原任务 id；请求摘要覆盖 project/text/resume 三要素。
  {
    const key = crypto.randomUUID();
    const taskId = crypto.randomUUID();
    const first = await startOperation({ ownerId: owner, operation: 'chat', key, requestHash: 'h1', taskId });
    assert(first.state === 'started', '首次应 started');
    const again = await beginChatOperation({ ...base, key });
    // beginChatOperation 用真实摘要（非 h1）→ 应 conflict；直接用 startOperation 同摘要验证 duplicate+in_progress
    const dup = await startOperation({ ownerId: owner, operation: 'chat', key, requestHash: 'h1' });
    assert(again.decision === 'conflict', '不同摘要应 conflict');
    assert(dup.state === 'duplicate' && dup.record.status === 'in_progress' && dup.record.taskId === taskId,
      '同摘要重复应返回 in_progress 原任务');
    const h = chatRequestHash({ projectId: project, text: base.text });
    const h2 = chatRequestHash({ projectId: project, text: base.text, resumeFromUserMessageId: crypto.randomUUID() });
    const h3 = chatRequestHash({ projectId: '00000000-0000-4000-8000-000000000009', text: base.text });
    assert(h !== h2 && h !== h3, '请求摘要应覆盖 project/text/resume 三要素');
    ok('原 key 重试：in_progress 带原 taskId；摘要覆盖三要素');
  }

  // 6) settle 幂等：终态后再次 settle 不改结果；清理只删记录、不动业务数据。
  {
    const key = crypto.randomUUID();
    const op = await startOperation({ ownerId: owner, operation: 'chat', key, requestHash: 'zz' });
    const s1 = await settleOperation({ id: op.record.id, status: 'done', resultRef: { messageIds: ['x'] } });
    const s2 = await settleOperation({ id: op.record.id, status: 'failed', resultRef: { messageIds: [] } });
    assert(s1?.status === 'done' && s2 === null, 'settle 只生效一次');
    // 造一条超期记录 + 一条业务数据，验证清理不删业务。
    await client.query(
      `insert into idempotency_operations (id, owner_id, operation, op_key, request_hash, status, created_at)
       values (gen_random_uuid(), $1, 'chat', $2, 'old', 'done', now() - interval '10 days')`,
      [owner, crypto.randomUUID()],
    );
    await client.query('insert into messages (id, project_id, owner_id, role, source, content) values ($1,$2,$3,$4,$5,$6)',
      [crypto.randomUUID(), project, owner, 'user', 'user', '业务消息应保留']);
    const beforeMsg = (await client.query('select count(*)::int as n from messages where owner_id=$1', [owner])).rows[0].n;
    const cleaned = await cleanupIdempotency(7);
    const afterMsg = (await client.query('select count(*)::int as n from messages where owner_id=$1', [owner])).rows[0].n;
    assert(cleaned.removed >= 1, '超期幂等记录应被清理');
    assert(afterMsg === beforeMsg, '清理幂等记录不得删业务消息');
    ok('清理：只删超期幂等记录，业务数据保留');
  }

  console.log('ALL PASS: P8.3 服务端幂等回归通过');
} finally {
  await client.query('delete from idempotency_operations where owner_id=$1', [owner]);
  await client.query('delete from messages where owner_id=$1', [owner]);
  await client.query('delete from users where id=$1', [owner]);
  await client.end();
}
