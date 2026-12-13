/**
 * P13.8.9 提醒展示确认回归：eligible / shown / dismissed 状态流转与幂等。真库、自清理。
 */
import { register } from 'node:module';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

register('./ts-test-loader.mjs', import.meta.url);
const repo = await import('../lib/repo/reminders.ts');
const shared = await import('../lib/p13/shared.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const owner = randomUUID();
const now = new Date('2026-12-12T12:30:00Z');
const day = shared.localDateOf(now, 'Asia/Shanghai');
try {
  await client.query('INSERT INTO users (id) VALUES ($1) ON CONFLICT DO NOTHING', [owner]);
  await repo.updateReminderSettings(owner, {
    enabled: true, channel: 'in_app', time: '00:00', timezone: 'Asia/Shanghai', pausedUntil: null,
  });

  // ---------- GET 不落 shown ----------
  const first = await repo.getInAppReminder(owner, now);
  assert(first.show === true, '符合条件时返回展示');
  assert(first.state === 'eligible', '状态为 eligible');
  const rowsAfterGet = (await client.query('SELECT count(*)::int n FROM daily_reminder_shows WHERE owner_id=$1', [owner])).rows[0].n;
  assert(rowsAfterGet === 0, 'GET 之后数据库没有任何展示记录（未确认渲染就不算已打扰）');
  ok('GET 只判断条件，不写 shown');

  // 重复 GET 仍为 eligible（前端没渲染就不该被吞掉）
  const secondGet = await repo.getInAppReminder(owner, now);
  assert(secondGet.show === true && secondGet.state === 'eligible', '未渲染时重复 GET 仍符合条件');
  ok('前端未渲染时重复请求不会丢失提醒');

  // ---------- 确认曝光 → shown ----------
  await repo.confirmReminderShown(owner, day);
  assert((await repo.getReminderShowState(owner, day)) === 'shown', '确认后状态为 shown');
  const afterShown = await repo.getInAppReminder(owner, now);
  assert(afterShown.show === false && afterShown.state === 'shown', 'shown 后同一天不再提示');
  ok('确认曝光后同一天不再打扰');

  // 幂等：重复确认不产生多行
  await repo.confirmReminderShown(owner, day);
  await repo.confirmReminderShown(owner, day);
  const rowCount = (await client.query('SELECT count(*)::int n FROM daily_reminder_shows WHERE owner_id=$1', [owner])).rows[0].n;
  assert(rowCount === 1, '重复曝光确认不产生多条记录');
  ok('重复曝光确认幂等');

  // ---------- dismiss ----------
  await repo.dismissReminder(owner, day);
  assert((await repo.getReminderShowState(owner, day)) === 'dismissed', '关闭后状态为 dismissed');
  const afterDismiss = await repo.getInAppReminder(owner, now);
  assert(afterDismiss.show === false && afterDismiss.state === 'dismissed', '关闭后当天不再提示');
  // 重复 dismiss 幂等
  await repo.dismissReminder(owner, day);
  const rowCount2 = (await client.query('SELECT count(*)::int n FROM daily_reminder_shows WHERE owner_id=$1', [owner])).rows[0].n;
  assert(rowCount2 === 1, '重复关闭不产生多条记录');
  ok('关闭后当天不重复打扰，重复关闭幂等');

  // dismiss 之后再 confirm 不应把状态改回 shown
  await repo.confirmReminderShown(owner, day);
  assert((await repo.getReminderShowState(owner, day)) === 'dismissed', '已关闭的记录不会被曝光确认改回 shown');
  ok('用户关闭优先于曝光确认，不会被回写');

  // ---------- 默认关闭行为不变 ----------
  await client.query('DELETE FROM daily_reminder_shows WHERE owner_id=$1', [owner]);
  await repo.updateReminderSettings(owner, { enabled: false, channel: '' });
  const disabled = await repo.getInAppReminder(owner, now);
  assert(disabled.show === false && disabled.state === 'disabled', '未开启时永不提示');
  ok('提醒默认关闭的既有行为保持不变');

  // ---------- 跨天 ----------
  await repo.updateReminderSettings(owner, {
    enabled: true, channel: 'in_app', time: '00:00', timezone: 'Asia/Shanghai', pausedUntil: null,
  });
  await repo.confirmReminderShown(owner, day);
  const nextDay = new Date('2026-12-13T12:30:00Z');
  const nextResult = await repo.getInAppReminder(owner, nextDay);
  const nextDayStr = shared.localDateOf(nextDay, 'Asia/Shanghai');
  const nextState = await repo.getReminderShowState(owner, nextDayStr);
  assert(nextState === null, '新的一天没有展示记录（前一天不阻断今天）');
  assert(nextResult.show === true || nextResult.state === 'eligible', '新一天可重新提示');
  ok('跨天后可重新提示，前一天状态不污染今天');
} finally {
  await client.query('DELETE FROM daily_reminder_shows WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM habit_activities WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM user_settings WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM users WHERE id = $1', [owner]);
  await client.end();
}

console.log(`\nP13.8.9 提醒状态回归：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
