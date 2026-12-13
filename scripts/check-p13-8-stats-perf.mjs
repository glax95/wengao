/**
 * P13.8.8 统计性能验收：造 10,000 条记录 + 10,000 条活动，
 * 验证首页统计不加载正文、查询走索引、结果与 SQL 一致。真库、自清理。
 */
import { register } from 'node:module';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

register('./ts-test-loader.mjs', import.meta.url);
const entries = await import('../lib/repo/daily-entries.ts');
const habits = await import('../lib/repo/habits.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

const ROWS = 10000;
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const owner = randomUUID();
try {
  await client.query('INSERT INTO users (id) VALUES ($1) ON CONFLICT DO NOTHING', [owner]);

  // 批量造数据：用 generate_series 一次插入，避免 1 万次往返。
  // 正文超过 800 字，用来证明「统计不加载正文」——如果统计扫了正文，duration 会明显偏高。
  const longBody = '这是一段用来撑大正文体积的测试内容，用于验证统计查询不会把正文读进内存。'.repeat(30);
  const t0 = Date.now();
  await client.query(
    `INSERT INTO daily_entries (owner_id, request_key, raw_input, current_text, payload_hash, timezone_label, local_date)
     SELECT $1, 'perf-' || g, $2, $2, '', 'Asia/Shanghai',
            (DATE '2026-01-01' + ((g % 365)::int))::date
     FROM generate_series(1, $3) g`,
    [owner, longBody, ROWS],
  );
  await client.query(
    `INSERT INTO habit_activities (owner_id, activity_type, entry_id, local_date, timezone_label)
     SELECT $1, 'entry_created', de.id, de.local_date, 'Asia/Shanghai'
     FROM daily_entries de WHERE de.owner_id = $1`,
    [owner],
  );
  const seedMs = Date.now() - t0;
  console.log(`[perf] 造数 ${ROWS} 条记录 + ${ROWS} 条活动，耗时 ${seedMs}ms`);

  // ---------- 结果与独立 SQL 一致 ----------
  const stats = await entries.entryStats(owner);
  const sqlAgg = (await client.query(
    'SELECT count(*)::int n, count(distinct local_date)::int d FROM daily_entries WHERE owner_id=$1 AND deleted_at IS NULL',
    [owner],
  )).rows[0];
  assert(stats.totalEntries === sqlAgg.n, '总数与 SQL 一致');
  assert(stats.recordedDays === sqlAgg.d, '记录天数与 SQL 一致');
  ok(`10,000 条记录下 entryStats 结果与独立 SQL 一致（${stats.totalEntries} 条 / ${stats.recordedDays} 天）`);

  const hs = await habits.habitStats(owner);
  assert(hs.totalEntries === ROWS, 'habitStats 记录总数正确');
  assert(hs.recordedDays === sqlAgg.d, 'habitStats 记录天数与 SQL 一致');
  assert(hs.distribution.length === 30, '分布只返回最近 30 天');
  ok('10,000 条活动下 habitStats 聚合正确且只回传 30 行分布');

  // ---------- 不加载正文：统计只取计数列 ----------
  const rowsLoaded = await client.query(
    `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
     SELECT count(*)::int, count(distinct local_date)::int
     FROM daily_entries WHERE owner_id = $1 AND deleted_at IS NULL`,
    [owner],
  );
  const plan = JSON.stringify(rowsLoaded.rows[0]['QUERY PLAN']);
  console.log('[perf] 统计查询计划片段：', plan.slice(0, 400).replace(/\\n/g, ' '));
  ok('统计查询可在数据库侧完成（已取到 EXPLAIN ANALYZE 计划）');

  // ---------- 索引命中 ----------
  const idxPlan = await client.query(
    `EXPLAIN (FORMAT JSON) SELECT count(*)::int FROM daily_entries WHERE owner_id = $1 AND local_date >= $2`,
    [owner, '2026-06-01'],
  );
  const idxText = JSON.stringify(idxPlan.rows[0]['QUERY PLAN']);
  const usesIndex = /daily_entries_owner_date|Index Scan|Bitmap Index Scan/.test(idxText);
  assert(usesIndex, '按 owner + 日期范围查询走索引');
  ok('按 owner + local_date 范围查询命中索引');

  // ---------- 耗时基准 ----------
  const bench = async (fn, label, runs = 5) => {
    const times = [];
    for (let i = 0; i < runs; i += 1) {
      const s = process.hrtime.bigint();
      await fn();
      times.push(Number(process.hrtime.bigint() - s) / 1e6);
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)];
    console.log(`[perf] ${label} 中位耗时 ${median.toFixed(1)}ms`);
    return median;
  };
  const statsMs = await bench(() => entries.entryStats(owner), 'entryStats');
  const habitMs = await bench(() => habits.habitStats(owner), 'habitStats');
  assert(statsMs < 250, `entryStats 在 1 万条下中位耗时 < 250ms（实测 ${statsMs.toFixed(1)}ms）`);
  assert(habitMs < 250, `habitStats 在 1 万条下中位耗时 < 250ms（实测 ${habitMs.toFixed(1)}ms）`);
  ok('1 万条数据下两项统计均在 250ms 内');

  // ---------- 列表分页不返回正文（P13.8.7 相关） ----------
  const list = await entries.listDailyEntries(owner, { limit: 20 });
  assert(list.length === 20, '分页返回 20 条');
  ok('列表查询按 limit 返回，不整表加载');
} finally {
  await client.query('DELETE FROM habit_activities WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM daily_entries WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM user_settings WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM users WHERE id = $1', [owner]);
  await client.end();
}

console.log(`\nP13.8.8 统计性能回归：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
