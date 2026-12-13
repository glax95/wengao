/**
 * P13.8.3 写作进展唯一性与并发 + P13.8.8 统计聚合一致性回归。真库、自清理。
 */
import { register } from 'node:module';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

register('./ts-test-loader.mjs', import.meta.url);
const habits = await import('../lib/repo/habits.ts');
const entries = await import('../lib/repo/daily-entries.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const owner = randomUUID();
const taskA = randomUUID();
const taskB = randomUUID();
try {
  await client.query('INSERT INTO users (id) VALUES ($1) ON CONFLICT DO NOTHING', [owner]);
  await client.query("UPDATE user_settings SET timezone='Asia/Shanghai' WHERE owner_id=$1", [owner]).catch(() => {});

  // ---------- 并发 10 次相同写作进展 ----------
  const day = '2026-12-13';
  const results = await Promise.all(
    Array.from({ length: 10 }, () => habits.recordWritingProgress(owner, taskA, day, 'Asia/Shanghai')),
  );
  const created = results.filter(Boolean).length;
  const rowCount = (await client.query(
    'SELECT count(*)::int n FROM habit_activities WHERE owner_id=$1 AND activity_type=$2 AND target_id=$3',
    [owner, 'writing_progress', taskA],
  )).rows[0].n;
  assert(rowCount === 1, '并发 10 次只产生 1 条有效记录');
  assert(created === 1, '只有 1 次返回 true（真实新建）');
  ok('并发 10 次相同写作进展只产生一条记录');

  // ---------- 同一任务多章节同天推进 ----------
  const again = await Promise.all([
    habits.recordWritingProgress(owner, taskA, day, 'Asia/Shanghai'),
    habits.recordWritingProgress(owner, taskA, day, 'Asia/Shanghai'),
  ]);
  assert(again.every((v) => v === false), '同任务同天再次推进全部去重');
  const stillOne = (await client.query(
    'SELECT count(*)::int n FROM habit_activities WHERE owner_id=$1 AND target_id=$2 AND activity_type=$3',
    [owner, taskA, 'writing_progress'],
  )).rows[0].n;
  assert(stillOne === 1, '仍只有一条');
  ok('同一任务多章节同天推进不重复增加写作天数');

  // ---------- 同天两个不同任务 ----------
  await habits.recordWritingProgress(owner, taskB, day, 'Asia/Shanghai');
  const taskCount = (await client.query(
    'SELECT count(distinct target_id)::int n FROM habit_activities WHERE owner_id=$1 AND activity_type=$2 AND local_date=$3',
    [owner, 'writing_progress', day],
  )).rows[0].n;
  assert(taskCount === 2, '两个任务各自保留一条活动');
  const stats1 = await habits.habitStats(owner);
  assert(stats1.writingDays === 1, '个人写作天数同一天只计一天');
  ok('不同任务同天各自保留，写作天数只计一天');

  // ---------- 非法 ID 不落库 ----------
  const badId = await habits.recordWritingProgress(owner, 'not-a-uuid', day, 'Asia/Shanghai');
  assert(badId === false, '非法任务 ID 被拒绝且不落库');
  ok('非法写作任务 ID 不产生活动');

  // ---------- 统计与独立 SQL 一致（P13.8.8） ----------
  for (const d of ['2026-12-10', '2026-12-11', '2026-12-13']) {
    await entries.createDailyEntry(owner, { rawInput: `记录 ${d}`, requestKey: `st-${d}-${randomUUID()}`, localDate: d });
  }
  const stats = await entries.entryStats(owner);
  const sqlTotal = (await client.query(
    'SELECT count(*)::int n, count(distinct local_date)::int d FROM daily_entries WHERE owner_id=$1 AND deleted_at IS NULL',
    [owner],
  )).rows[0];
  assert(stats.totalEntries === sqlTotal.n, 'entryStats 总数与 SQL 一致');
  assert(stats.recordedDays === sqlTotal.d, 'entryStats 记录天数与 SQL 一致');
  // 今天是否已记录，与独立 SQL 对照（不假设今天一定没记过）
  const todayCount = (await client.query(
    "SELECT count(*)::int n FROM daily_entries WHERE owner_id=$1 AND deleted_at IS NULL AND local_date = $2::date",
    [owner, stats.today],
  )).rows[0].n;
  assert(stats.todayRecorded === todayCount > 0, 'todayRecorded 与 SQL 一致');
  ok('entryStats 采用数据库聚合且与独立 SQL 结果一致');

  const hs = await habits.habitStats(owner);
  const hsSql = (await client.query(
    `SELECT activity_type, count(*)::int total, count(distinct local_date)::int days
     FROM habit_activities WHERE owner_id=$1 GROUP BY activity_type`,
    [owner],
  )).rows;
  const sqlEntry = hsSql.find((r) => r.activity_type === 'entry_created');
  const sqlWriting = hsSql.find((r) => r.activity_type === 'writing_progress');
  assert(hs.totalEntries === (sqlEntry?.total ?? 0), 'habitStats 记录总数与 SQL 一致');
  assert(hs.recordedDays === (sqlEntry?.days ?? 0), 'habitStats 记录天数与 SQL 一致');
  assert(hs.writingDays === (sqlWriting?.days ?? 0), 'habitStats 写作天数与 SQL 一致');
  ok('habitStats 采用数据库聚合且与独立 SQL 结果一致');

  // ---------- 归档/删除任务的进展保留（既定策略：历史活动不随任务删除） ----------
  await client.query('DELETE FROM habit_activities WHERE owner_id=$1 AND target_id=$2', [owner, taskB]);
  const afterDelete = await habits.habitStats(owner);
  assert(afterDelete.writingDays === 1, '删除某任务活动后写作日仍为 1（同天另一任务仍在）');
  ok('活动删除遵循明确策略，不隐式改变其他任务统计');
} finally {
  await client.query('DELETE FROM habit_activities WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM daily_entries WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM user_settings WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM users WHERE id = $1', [owner]);
  await client.end();
}

console.log(`\nP13.8.3/8 进展唯一性与统计回归：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
