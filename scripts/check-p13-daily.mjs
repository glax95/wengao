/**
 * P13.1 每日一笔回归：纯函数（时区/日期/DST）+ 真库（幂等/隔离/原文/日历/软删除）。
 * 自清理，不调模型，不写假数据到真实作者。
 */
import { register } from 'node:module';
import pg from 'pg';

register('./ts-test-loader.mjs', import.meta.url);
const date = await import('../lib/p13/date.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

// ---- 纯函数：时区与日期边界 ----
assert(date.isValidLocalDate('2026-02-28'), '合法日期');
assert(!date.isValidLocalDate('2026-02-30'), '拒绝不存在的日期');
assert(!date.isValidLocalDate('2026-2-3'), '拒绝非补零格式');
assert(date.localDateOf(new Date('2026-12-13T02:00:00Z'), 'Asia/Shanghai') === '2026-12-13', 'UTC+8 跨日正确');
assert(date.localDateOf(new Date('2026-12-13T02:00:00Z'), 'America/Los_Angeles') === '2026-12-12', 'UTC-8 仍是前一天');
// DST 春季跳变：2026-03-08 02:00 本地 PST→PDT，07:30Z 仍为 03-07 23:30，10:30Z 已是 03-08 03:30。
assert(date.localDateOf(new Date('2026-03-08T07:30:00Z'), 'America/Los_Angeles') === '2026-03-07', 'DST 跳变前本地仍前一天');
assert(date.localDateOf(new Date('2026-03-08T10:30:00Z'), 'America/Los_Angeles') === '2026-03-08', 'DST 跳变后本地跨日正确');
assert(date.localDateOf(new Date('2026-11-01T09:30:00Z'), 'America/Los_Angeles') === '2026-11-01', 'DST 秋季重复小时');
const { weekStart, weekEnd } = date.weekBounds('2026-12-13');
assert(weekStart === '2026-12-07' && weekEnd === '2026-12-13', '周一起止正确');
const backfill = date.resolveLocalDate('2026-12-01', 'Asia/Shanghai', new Date('2026-12-13T12:00:00Z'));
assert(backfill.date === '2026-12-01' && backfill.backfilled === true, '补录日期与标记正确');
const today = date.resolveLocalDate(undefined, 'Asia/Shanghai', new Date('2026-12-13T12:00:00Z'));
assert(today.backfilled === false, '今天记录不标补录');
let rejectedTz = false;
try { date.assertIanaTimezone('Not/AZone'); } catch { rejectedTz = true; }
assert(rejectedTz, '非法时区被拒');
ok('日期时区：UTC±跨日、DST 跳变/重复、补录、周界、非法时区');

// ---- 真库 ----
const url = process.env.DATABASE_URL;
const client = new pg.Client({ connectionString: url });
await client.connect();
const owner = crypto.randomUUID();
const attacker = crypto.randomUUID();
const key1 = `p13-${crypto.randomUUID()}`;
const key2 = `p13-${crypto.randomUUID()}`;
try {
  await client.query('INSERT INTO user_settings (owner_id, timezone) VALUES ($1,$2)', [owner, 'Asia/Shanghai']);
  const entries = await import('../lib/repo/daily-entries.ts');
  const habits = await import('../lib/repo/habits.ts');
  const relations = await import('../lib/repo/daily-entry-relations.ts');

  const e1Result = await entries.createDailyEntry(owner, {
    rawInput: '今天读到一个观点：工具不是目的。', requestKey: key1, entryType: 'learning',
  });
  const e1 = e1Result.entry;
  assert(e1.rawInput === '今天读到一个观点：工具不是目的。' && e1.currentText === e1.rawInput, '原文与当前正文一致');
  assert(e1.localDate && e1.timezoneLabel === 'Asia/Shanghai' && e1.backfilled === false, '日期与时区落库');

  // 幂等：同 requestKey 重试不重复
  const againResult = await entries.createDailyEntry(owner, {
    rawInput: '今天读到一个观点：工具不是目的。', requestKey: key1, entryType: 'learning',
  });
  const again = againResult.entry;
  assert(again.id === e1.id, '同 requestKey 幂等返回同一条');
  assert(againResult.outcome === 'idempotent_replay', '幂等命中标记为 idempotent_replay');
  const cnt = await client.query('select count(*)::int n from daily_entries where owner_id=$1', [owner]);
  assert(cnt.rows[0].n === 1, '重试不产生重复记录');

  // 一日多笔
  const e2Result = await entries.createDailyEntry(owner, { rawInput: '另一个想法', requestKey: key2 });
  const e2 = e2Result.entry;
  assert(e2.id !== e1.id && e2.localDate === e1.localDate, '同日多笔各自保存、日期相同');
  const cal = await entries.entryCalendar(owner, e1.localDate, e1.localDate);
  assert(cal[e1.localDate] === 2, '日历当天计数 2 笔');

  // entry_created 各一条，编辑不新增活动
  const actBefore = await client.query("select count(*)::int n from habit_activities where owner_id=$1 and activity_type='entry_created'", [owner]);
  assert(actBefore.rows[0].n === 2, '两条记录各一条创建活动');
  await entries.updateDailyEntry(owner, e1.id, { currentText: '改写后的正文' });
  const actAfter = await client.query("select count(*)::int n from habit_activities where owner_id=$1 and activity_type='entry_created'", [owner]);
  assert(actAfter.rows[0].n === 2, '编辑不新增记录活动');
  const edits = await client.query('select count(*)::int n from daily_entry_edits where entry_id=$1', [e1.id]);
  assert(edits.rows[0].n === 1, '编辑写入历史');
  const fresh = await entries.getDailyEntryDetail(owner, e1.id);
  assert(fresh.entry.rawInput === '今天读到一个观点：工具不是目的。' && fresh.entry.currentText === '改写后的正文', '原文不被覆盖，当前正文已更新');

  // owner 隔离
  let denied = false;
  try { await entries.getDailyEntryDetail(attacker, e1.id); } catch { denied = true; }
  assert(denied, '跨 owner 读详情被拒');
  const attackerList = await entries.listDailyEntries(attacker);
  assert(attackerList.length === 0, '跨 owner 列表为空');

  // 跨 owner 关联被拒
  let relDenied = false;
  try { await relations.addEntryRelation(attacker, e1.id, 'daily_entry', e2.id); } catch { relDenied = true; }
  assert(relDenied, '跨 owner 建立关联被拒');
  const rel = await relations.addEntryRelation(owner, e1.id, 'daily_entry', e2.id);
  assert(rel.id, '同 owner 关联成功');
  await relations.removeEntryRelation(owner, rel.id);
  const stillThere = await client.query('select count(*)::int n from daily_entries where id in ($1,$2)', [e1.id, e2.id]);
  assert(stillThere.rows[0].n === 2, '解除关联不删两端');

  // 软删除
  await entries.deleteDailyEntry(owner, e2.id);
  const afterDel = await entries.listDailyEntries(owner);
  assert(afterDel.length === 1 && afterDel[0].id === e1.id, '软删后默认列表不含已删记录');
  const rawStill = await client.query('select deleted_at from daily_entries where id=$1', [e2.id]);
  assert(rawStill.rows[0].deleted_at !== null, '软删保留原始行');

  // 统计不把打开/编辑计为记录日
  const hs = await habits.habitStats(owner);
  assert(hs.recordedDays === 1 && hs.totalEntries === 2, '记录天数去重、条数真实');
  ok('真库：幂等/原文保护/编辑历史/owner 隔离/关联安全/软删/统计去重');
} finally {
  await client.query('delete from habit_activities where owner_id=$1', [owner]);
  await client.query('delete from daily_entry_relations where owner_id=$1', [owner]);
  await client.query('delete from daily_entry_edits where owner_id=$1', [owner]);
  await client.query('delete from daily_entries where owner_id=$1', [owner]);
  await client.query('delete from user_settings where owner_id=$1', [owner]);
  await client.end();
}

console.log(`\nP13.1 每日一笔回归：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
