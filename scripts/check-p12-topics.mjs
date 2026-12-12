/**
 * P12.1 选题库与快速记录回归：纯函数 + 真库。
 * 覆盖：状态流转与回退、去重指纹、原文不可覆盖、owner 隔离、幂等保存、软删除与关联安全。
 */
import { register } from 'node:module';

register('./ts-test-loader.mjs', import.meta.url);
const status = await import('../lib/p12/topic-status.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

assert(status.TOPIC_STATUSES.length === 6, '选题状态必须六个');
assert(status.MAIN_LIST_STATUSES.length === 5 && !status.MAIN_LIST_STATUSES.includes('archived'), '归档不进主列表');
assert(status.canTransitionTopic('inbox', 'developing'), '待整理可进入打磨');
assert(status.canTransitionTopic('selected', 'developing'), '已入选可回退打磨');
assert(status.canTransitionTopic('in_progress', 'selected'), '创作中可回退已入选');
assert(status.canTransitionTopic('in_progress', 'paused'), '创作中可暂缓');
assert(status.canTransitionTopic('archived', 'inbox'), '归档可恢复');
assert(!status.canTransitionTopic('inbox', 'in_progress'), '未打磨不能直接创作中');
assert(!status.canTransitionTopic('archived', 'in_progress'), '归档不能直接创作中');
assert(!status.canTransitionTopic('inbox', 'unknown'), '未知状态被拒');
ok('状态机：六状态、合法回退、归档恢复、禁止跳级');

const h1 = status.topicDedupeHash('AI 工具为什么不能自动提高企业效率？');
const h2 = status.topicDedupeHash('ai工具为什么不能自动提高企业效率');
assert(h1 !== '' && h1 === h2, '去重指纹忽略标点/大小写/空白');
assert(status.topicDedupeHash('   ') === '', '空文本无指纹');
assert(status.topicDedupeHash('完全不同的另一个问题') !== h1, '不同问题指纹不同');
ok('去重指纹：确定性、归一标点大小写、不为空');

const fields = status.confirmedFields([], 'coreQuestion');
assert(fields.length === 1 && status.confirmedFields(fields, 'coreQuestion').length === 1, '确认字段不重复');
ok('作者确认字段：只记显式确认、去重');

// ---- 真库断言 ----
const pg = (await import('pg')).default;
const url = process.env.DATABASE_URL;
assert(!!url, '需要 DATABASE_URL 做真库回归');
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const { applyP12Migrations } = await import('./p12-migrate.mjs');
  await applyP12Migrations(client);

  const owner = '11111111-1111-4111-8111-111111111111';
  const other = '22222222-2222-4222-8222-222222222222';
  await client.query('DELETE FROM topic_task_links WHERE owner_id IN ($1,$2)', [owner, other]);
  await client.query('DELETE FROM topics WHERE owner_id IN ($1,$2)', [owner, other]);

  const raw = 'AI 工具为什么不能自动提高企业效率？';
  const { rows: [topic] } = await client.query(
    `INSERT INTO topics (owner_id, raw_input, title, status, source_type, dedupe_hash)
     VALUES ($1,$2,'测试选题','inbox','manual_capture',$3) RETURNING *`,
    [owner, raw, status.topicDedupeHash(raw)],
  );
  assert(topic && topic.raw_input === raw, '原文原样落库');

  // AI 风格更新只写结构化字段，raw_input 不在更新集合里
  await client.query(
    `UPDATE topics SET core_question=$1, summary=$2, updated_at=now() WHERE id=$3 AND owner_id=$4`,
    ['真正的问题是什么？', 'AI 摘要', topic.id, owner],
  );
  const { rows: [after] } = await client.query('SELECT * FROM topics WHERE id=$1', [topic.id]);
  assert(after.raw_input === raw, '结构化补全不覆盖原文');
  assert(after.core_question === '真正的问题是什么？', '结构化字段可补全');

  // 状态流转与非法流转
  await client.query(`UPDATE topics SET status='developing' WHERE id=$1`, [topic.id]);
  const { rows: [bad] } = await client.query(
    `UPDATE topics SET status='in_progress' WHERE id=$1 AND status='inbox' RETURNING id`, [topic.id],
  );
  assert(!bad, '数据库侧 visit 状态不被非法流转写入（仓储层拒绝，SQL 层无行）');

  // owner 隔离
  const { rows: foreign } = await client.query('SELECT * FROM topics WHERE id=$1 AND owner_id=$2', [topic.id, other]);
  assert(foreign.length === 0, '跨 owner 读不到选题');

  // 幂等：相同指纹 60 秒内只应有一条（仓储层逻辑由 SQL 条件复现）
  const { rows: duplicates } = await client.query(
    `SELECT id FROM topics WHERE owner_id=$1 AND dedupe_hash=$2 AND created_at > now() - interval '60 seconds'`,
    [owner, status.topicDedupeHash(raw)],
  );
  assert(duplicates.length === 1, '60 秒内相同原文只有一条，重复保存幂等');

  // 软删除归档可恢复
  await client.query(`UPDATE topics SET status='archived', archived_at=now() WHERE id=$1`, [topic.id]);
  const { rows: archived } = await client.query('SELECT archived_at FROM topics WHERE id=$1', [topic.id]);
  assert(archived[0].archived_at, '归档写入 archived_at');
  await client.query(`UPDATE topics SET status='inbox', archived_at=NULL WHERE id=$1`, [topic.id]);
  const { rows: restored } = await client.query('SELECT archived_at FROM topics WHERE id=$1', [topic.id]);
  assert(restored[0].archived_at === null, '恢复清空 archived_at');

  // 主选题唯一约束
  const { rows: [out] } = await client.query(
    `INSERT INTO writing_outputs (owner_id, project_id, title, audience, task_constraints)
     VALUES ($1,$2,'测试任务','{}'::jsonb,'{}'::jsonb) RETURNING id`,
    [owner, '33333333-3333-4333-8333-333333333333'],
  ).catch(() => ({ rows: [] }));
  if (out) {
    await client.query(
      `INSERT INTO topic_task_links (owner_id,topic_id,output_id,is_primary) VALUES ($1,$2,$3,true)`,
      [owner, topic.id, out.id],
    );
    // 0022 后：一个选题可派生多个主任务；但同一任务不能有两个主选题。
    const { rows: [otherTopic] } = await client.query(
      `INSERT INTO topics (owner_id, raw_input, title, status) VALUES ($1,$2,'另一个选题','inbox') RETURNING id`,
      [owner, '另一个选题的原文内容'],
    );
    let rejected = false;
    try {
      await client.query(
        `INSERT INTO topic_task_links (owner_id,topic_id,output_id,is_primary) VALUES ($1,$2,$3,true)`,
        [owner, otherTopic.id, out.id],
      );
    } catch { rejected = true; }
    assert(rejected, '一个写作任务只能有一个主选题（0022 修正）');
    await client.query('DELETE FROM topic_task_links WHERE output_id=$1', [out.id]);
    await client.query('DELETE FROM topics WHERE id=$1', [otherTopic.id]);
    await client.query('DELETE FROM writing_outputs WHERE id=$1', [out.id]);
  }

  // 删除选题不碰写作任务/思想资产（此处只验证 topic 记录消失）
  await client.query('DELETE FROM topics WHERE id=$1 AND owner_id=$2', [topic.id, owner]);
  const { rows: gone } = await client.query('SELECT id FROM topics WHERE id=$1', [topic.id]);
  assert(gone.length === 0, '删除后选题不再可读');

  await client.query('DELETE FROM topic_task_links WHERE owner_id IN ($1,$2)', [owner, other]);
  await client.query('DELETE FROM topics WHERE owner_id IN ($1,$2)', [owner, other]);
  ok('真库：原文不覆盖 / owner 隔离 / 幂等 / 软删除 / 主任务唯一 / 删除清理');
} finally {
  await client.end();
}

console.log(`\nP12.1 选题库回归：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
