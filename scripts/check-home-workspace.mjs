/**
 * 首页分流回归：新/老用户判定只看真实数据（不看 cookie），
 * 项目入口按真实状态跳转，首页快照按 owner 隔离且不产出他人数据。真库、自清理。
 */
import { register } from 'node:module';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

register('./ts-test-loader.mjs', import.meta.url);
const audience = await import('../lib/home/audience.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

// ---------- 纯函数：判定口径 ----------
const empty = { projectCount: 0, writingOutputCount: 0, dailyEntryCount: 0, topicCount: 0 };
assert(audience.classifyHomeAudience(empty) === 'new', '四类数据全空判为新用户');
for (const key of ['projectCount', 'writingOutputCount', 'dailyEntryCount', 'topicCount']) {
  const signals = { ...empty, [key]: 1 };
  assert(audience.classifyHomeAudience(signals) === 'returning', `仅 ${key} 有 1 条即为老用户`);
}
ok('新/老用户判定只看真实数据，任一类存在即老用户');

// ---------- 纯函数：项目入口按状态跳转 ----------
assert(audience.projectEntryHref('p1', 'setup') === '/studio/p1/setup', '立项中回立项页');
assert(audience.projectEntryHref('p1', 'writing') === '/studio/p1/outputs', '写作中进输出列表');
assert(audience.projectEntryHref('p1', 'auditing') === '/studio/p1/outputs', '审校中进输出列表');
ok('项目继续入口按真实状态决定去向');

assert(audience.projectStatusLabel('setup') === '立项中', 'setup 标签');
assert(audience.projectStatusLabel('auditing') === '审校中', 'auditing 标签');
assert(audience.projectStatusLabel('weird') === 'weird', '未知状态原样返回，不编造');
ok('项目状态标签未知值不编造');

// ---------- 真库：快照按 owner 隔离 ----------
const { getHomeSnapshot } = await import('../lib/repo/home.ts');
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const ownerA = randomUUID();
const ownerB = randomUUID();
try {
  await client.query('INSERT INTO users (id) VALUES ($1), ($2) ON CONFLICT DO NOTHING', [ownerA, ownerB]);

  const fresh = await getHomeSnapshot(ownerA);
  assert(fresh.audience === 'new', '无数据 owner 判为新用户');
  assert(fresh.projects.length === 0, '无数据 owner 项目列表为空');
  assert(fresh.stats.totalEntries === 0, '无数据 owner 记录数为 0');
  ok('无数据 owner 得到空快照');

  await client.query(
    `INSERT INTO projects (owner_id, title, premise, status) VALUES ($1, '测试项目甲', '前提甲', 'writing')`,
    [ownerA],
  );
  const projectId = (await client.query('SELECT id FROM projects WHERE owner_id = $1', [ownerA])).rows[0].id;
  await client.query(
    `INSERT INTO writing_outputs (owner_id, project_id, title, content_form, primary_purpose,
       channel_family, audience, task_constraints, workflow_status)
     VALUES ($1, $2, '测试任务甲', 'long_form', 'share', 'general', '{}'::jsonb, '{}'::jsonb, 'writing')`,
    [ownerA, projectId],
  );
  await client.query(
    `INSERT INTO daily_entries (owner_id, request_key, raw_input, current_text, timezone_label, local_date)
     VALUES ($1, 'home-regression-1', '今天记一笔', '今天记一笔', 'Asia/Shanghai', CURRENT_DATE)`,
    [ownerA],
  );

  const withData = await getHomeSnapshot(ownerA);
  assert(withData.audience === 'returning', '有真实数据判为老用户');
  assert(withData.projects.length === 1, '项目列表只有自己的 1 个项目');
  assert(withData.projects[0].activeOutputCount === 1, '项目聚合到 1 篇写作任务');
  assert(withData.projects[0].latestOutputTitle === '测试任务甲', '项目最近写作任务标题来自真实数据');
  assert(withData.projects[0].entryHref === `/studio/${projectId}/outputs`, 'writing 状态入口进输出列表');
  assert(withData.stats.totalEntries === 1, '记录数与真实写入一致');
  ok('老用户快照聚合真实项目、写作任务与记录');

  const other = await getHomeSnapshot(ownerB);
  assert(other.audience === 'new', '另一 owner 不受影响，仍为新用户');
  assert(other.projects.length === 0, '另一 owner 看不到测试项目');
  ok('快照严格按 owner 隔离');
} finally {
  await client.query('DELETE FROM habit_activities WHERE owner_id = ANY($1::uuid[])', [[ownerA, ownerB]]);
  await client.query('DELETE FROM writing_outputs WHERE owner_id = ANY($1::uuid[])', [[ownerA, ownerB]]);
  await client.query('DELETE FROM daily_entries WHERE owner_id = ANY($1::uuid[])', [[ownerA, ownerB]]);
  await client.query('DELETE FROM projects WHERE owner_id = ANY($1::uuid[])', [[ownerA, ownerB]]);
  await client.query('DELETE FROM user_settings WHERE owner_id = ANY($1::uuid[])', [[ownerA, ownerB]]);
  await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[ownerA, ownerB]]);
  await client.end();
}

console.log(`\n${passed} PASS / ${failed} FAIL`);
if (failed > 0) process.exit(1);
