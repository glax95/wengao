/**
 * P13.8.1 时区与日期一致性回归：三时区跨午夜、DST 边界、禁未来日期、月份工具、
 * 时区设置只影响后续写入不重算历史。真库、自清理。
 */
import { register } from 'node:module';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

register('./ts-test-loader.mjs', import.meta.url);
const date = await import('../lib/p13/date.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

// ---------- 跨午夜：同一 UTC 时刻在不同时区属不同自然日 ----------
// 2026-03-15T23:30:00Z
const instant = new Date('2026-03-15T23:30:00Z');
assert(date.localDateOf(instant, 'Asia/Shanghai') === '2026-03-16', '上海 23:30Z 已过午夜 → 16 日');
assert(date.localDateOf(instant, 'Europe/London') === '2026-03-15', '伦敦同刻仍是 15 日');
assert(date.localDateOf(instant, 'America/Los_Angeles') === '2026-03-15', '洛杉矶同刻仍是 15 日');
ok('同一时刻在三个时区得到不同自然日，未用 UTC 日期');

// ---------- 三时区各自的跨午夜边界 ----------
const shCase = new Date('2026-06-01T15:59:00Z'); // 上海 23:59
assert(date.localDateOf(shCase, 'Asia/Shanghai') === '2026-06-01', '上海 23:59 仍是 1 日');
assert(date.localDateOf(new Date('2026-06-01T16:01:00Z'), 'Asia/Shanghai') === '2026-06-02', '上海 00:01 进入 2 日');

const laCase = new Date('2026-06-02T06:59:00Z'); // 洛杉矶 23:59 (PDT, UTC-7)
assert(date.localDateOf(laCase, 'America/Los_Angeles') === '2026-06-01', '洛杉矶 23:59 仍是 1 日');
assert(date.localDateOf(new Date('2026-06-02T07:01:00Z'), 'America/Los_Angeles') === '2026-06-02', '洛杉矶 00:01 进入 2 日');

const lonCase = new Date('2026-06-01T22:59:00Z'); // 伦敦 23:59 (BST, UTC+1)
assert(date.localDateOf(lonCase, 'Europe/London') === '2026-06-01', '伦敦 23:59 仍是 1 日');
assert(date.localDateOf(new Date('2026-06-01T23:01:00Z'), 'Europe/London') === '2026-06-02', '伦敦 00:01 进入 2 日');
ok('三个时区跨午夜边界各自正确');

// ---------- 夏令时切换 ----------
// 美国 2026-03-08 02:00 进入 PDT（UTC-8 → UTC-7）
assert(date.localDateOf(new Date('2026-03-08T07:30:00Z'), 'America/Los_Angeles') === '2026-03-07', 'DST 前 23:30 PST 仍是 7 日');
assert(date.localDateOf(new Date('2026-03-08T09:30:00Z'), 'America/Los_Angeles') === '2026-03-08', 'DST 后 02:30 PDT 是 8 日');
// 美国 2026-11-01 回退 PST
assert(date.localDateOf(new Date('2026-11-01T08:30:00Z'), 'America/Los_Angeles') === '2026-11-01', 'DST 回退当天仍在同日');
// 伦敦 2026-03-29 BST 开始
assert(date.localDateOf(new Date('2026-03-29T00:30:00Z'), 'Europe/London') === '2026-03-29', '伦敦 BST 切换当天日期正确');
ok('夏令时切换前后日期与周边界正确');

// ---------- 周边界 ----------
assert(date.weekBounds('2026-03-08').weekStart === '2026-03-02', '周起点为周一');
assert(date.weekBounds('2026-03-08').weekEnd === '2026-03-08', '周日为周终点');
assert(date.weekBounds('2026-03-09').weekStart === '2026-03-09', '周一是新一周起点');
ok('周边界按周一至周日');

// ---------- 禁止未来日期 ----------
const tz = 'Asia/Shanghai';
const now = new Date('2026-12-13T04:00:00Z'); // 上海 12:00
assert(date.resolveLocalDate('2026-12-12', tz, now).date === '2026-12-12', '补录过去日期允许');
assert(date.resolveLocalDate('2026-12-12', tz, now).backfilled === true, '过去日期标记为补录');
assert(date.resolveLocalDate(undefined, tz, now).date === '2026-12-13', '未指定取今天');
let futureRejected = false;
try { date.resolveLocalDate('2026-12-14', tz, now); } catch { futureRejected = true; }
assert(futureRejected, '未来日期被拒绝');
let badDateRejected = false;
try { date.resolveLocalDate('2026-02-30', tz, now); } catch { badDateRejected = true; }
assert(badDateRejected, '不存在的日期被拒绝');
ok('允许补录、禁止未来、拒绝非法日期');

// ---------- 月份工具（不用 UTC 月份） ----------
assert(date.currentLocalMonth('Asia/Shanghai', new Date('2026-12-31T16:30:00Z')) === '2027-01', '上海跨年进入 2027-01');
assert(date.currentLocalMonth('America/Los_Angeles', new Date('2026-12-31T16:30:00Z')) === '2026-12', '洛杉矶同刻仍是 2026-12');
assert(date.monthBounds('2026-02').to === '2026-02-28', '平年二月末为 28');
assert(date.monthBounds('2028-02').to === '2028-02-29', '闰年二月末为 29');
assert(date.shiftMonth('2026-01', -1) === '2025-12', '往前跨年');
assert(date.shiftMonth('2026-12', 1) === '2027-01', '往后跨年');
ok('当前月份按本地时区、月边界与跨年推移正确');

// ---------- 浏览器时区探测来源 ----------
const detected = date.detectBrowserTimezone();
assert(typeof detected.timezone === 'string' && detected.timezone.length > 0, '探测到非空时区');
assert(detected.source === 'browser' || detected.source === 'fallback', '来源标记合法');
ok('浏览器时区探测带来源标记');

// ---------- 真库：改时区不重算历史 ----------
const { setOwnerTimezone, getTimezoneSetting, initTimezoneIfUnset } = await import('../lib/repo/user-settings.ts');
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const owner = randomUUID();
try {
  await client.query('INSERT INTO users (id) VALUES ($1) ON CONFLICT DO NOTHING', [owner]);

  const before = await getTimezoneSetting(owner);
  assert(before.source === 'default', '从未设置时来源为 default');

  const first = await initTimezoneIfUnset(owner, 'America/Los_Angeles');
  assert(first.initialized === true, '首次初始化写入');
  assert(first.setting.timezone === 'America/Los_Angeles', '首次按浏览器时区落地');

  const second = await initTimezoneIfUnset(owner, 'Asia/Shanghai');
  assert(second.initialized === false, '已有设置不被 initOnly 覆盖');
  assert(second.setting.timezone === 'America/Los_Angeles', '保持原时区');

  // 写入一条历史记录，再改时区，历史 local_date 不变
  await client.query(
    `INSERT INTO daily_entries (owner_id, request_key, raw_input, current_text, timezone_label, local_date)
     VALUES ($1, 'tz-reg-1', '历史记录', '历史记录', 'America/Los_Angeles', '2026-03-07')`,
    [owner],
  );
  await setOwnerTimezone(owner, 'Europe/London');
  // date 列用 to_char 取文本，避免 pg 把 date 解析成本地零点 Date 造成误判
  const histRow = await client.query(
    "SELECT to_char(local_date, 'YYYY-MM-DD') AS d, timezone_label FROM daily_entries WHERE owner_id = $1",
    [owner],
  );
  assert(histRow.rows[0].d === '2026-03-07', '改时区后历史 local_date 不变');
  assert(histRow.rows[0].timezone_label === 'America/Los_Angeles', '历史记录保留写入时时区标签');
  ok('时区设置持久化、不被覆盖、历史日期不漂移');

  let invalidRejected = false;
  try { await setOwnerTimezone(owner, 'Not/AZone'); } catch { invalidRejected = true; }
  assert(invalidRejected, '非法时区被拒绝');
  ok('非法时区不落库');
} finally {
  await client.query('DELETE FROM habit_activities WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM daily_entries WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM user_settings WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM users WHERE id = $1', [owner]);
  await client.end();
}

console.log(`\nP13.8.1 时区回归：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
