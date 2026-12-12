/**
 * P13.2 习惯反馈回归：记录日与写作推进日分开统计、writing_progress 去重、编辑/打开不产生新记录日。
 * 真库、自清理。
 */
import { register } from 'node:module';
import pg from 'pg';

register('./ts-test-loader.mjs', import.meta.url);

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const owner = crypto.randomUUID();
const taskId = crypto.randomUUID();
try {
  await client.query('INSERT INTO user_settings (owner_id, timezone) VALUES ($1,$2)', [owner, 'Asia/Shanghai']);
  const entries = await import('../lib/repo/daily-entries.ts');
  const habits = await import('../lib/repo/habits.ts');

  // 同一天两条记录
  await entries.createDailyEntry(owner, { rawInput: '第一条', requestKey: `h1-${crypto.randomUUID()}`, localDate: '2026-12-10' });
  await entries.createDailyEntry(owner, { rawInput: '第二条', requestKey: `h2-${crypto.randomUUID()}`, localDate: '2026-12-10' });
  // 另一天一条
  await entries.createDailyEntry(owner, { rawInput: '第三条', requestKey: `h3-${crypto.randomUUID()}`, localDate: '2026-12-11' });

  // 写作推进：同一任务同一天只记一次
  const first = await habits.recordWritingProgress(owner, taskId, '2026-12-10', 'Asia/Shanghai');
  const second = await habits.recordWritingProgress(owner, taskId, '2026-12-10', 'Asia/Shanghai');
  assert(first === true && second === false, '同任务同日写作进展只记一次');
  await habits.recordWritingProgress(owner, taskId, '2026-12-11', 'Asia/Shanghai');

  const hs = await habits.habitStats(owner);
  assert(hs.recordedDays === 2, '记录天数按本地日期去重（2 天）');
  assert(hs.totalEntries === 3, '记录条数为 3');
  assert(hs.writingDays === 2, '写作推进天数为 2，与记录日分开');

  // 编辑旧记录不新增记录日
  const list = await entries.listDailyEntries(owner);
  await entries.updateDailyEntry(owner, list[0].id, { currentText: '编辑后' });
  const hs2 = await habits.habitStats(owner);
  assert(hs2.recordedDays === hs.recordedDays && hs2.totalEntries === hs.totalEntries, '编辑不新增记录日/条数');

  // 纯统计不产生活动
  await habits.derivationStats(owner);
  await entries.entryCalendar(owner, '2026-12-01', '2026-12-31');
  const cnt = await client.query('select count(*)::int n from habit_activities where owner_id=$1', [owner]);
  assert(cnt.rows[0].n === 5, '查看统计/日历不产生任何活动事件（3 记录 + 2 写作）');

  // 温和口径：没有负面文案字段
  assert(!('streak' in hs) && !('missed' in hs), '统计不含断签/连续天数字段');
  ok('习惯统计：记录日/写作日分开、写作去重、编辑与查看不计、无惩罚字段');
} finally {
  await client.query('delete from habit_activities where owner_id=$1', [owner]);
  await client.query('delete from daily_entry_edits where owner_id=$1', [owner]);
  await client.query('delete from daily_entries where owner_id=$1', [owner]);
  await client.query('delete from user_settings where owner_id=$1', [owner]);
  await client.end();
}

console.log(`\nP13.2 习惯反馈回归：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
