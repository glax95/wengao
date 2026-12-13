/**
 * P13.6 应用内轻提示回归：默认关闭、显式渠道授权、本地时区到点、每天一次、
 * 可暂停/一键关闭、文案无催促。真库、自清理，不发任何站外通知。
 */
import { register } from 'node:module';
import pg from 'pg';

register('./ts-test-loader.mjs', import.meta.url);
const reminder = await import('../lib/p13/reminder.ts');
const shared = await import('../lib/p13/shared.ts');
const localDateOf = shared.localDateOf;

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

const now = new Date('2026-12-12T12:30:00Z');
const base = { enabled: true, time: '20:00', timezone: 'Asia/Shanghai', pausedUntil: null, channel: 'in_app' };
assert(reminder.isValidReminderTime('20:00') && !reminder.isValidReminderTime('25:00'), '提醒时间格式校验');
const before = reminder.shouldShowInAppReminder({ settings: base, now: new Date('2026-12-12T11:59:00Z'), lastShownLocalDate: null, todayRecorded: false, hasCarry: false });
assert(!before.show, '未到授权时间不提示');
const due = reminder.shouldShowInAppReminder({ settings: base, now, lastShownLocalDate: null, todayRecorded: false, hasCarry: false });
assert(due.show && due.text.length > 0, '到点且未记录时给一句温和提示');
assert(!reminder.FORBIDDEN_REMINDER_PHRASES.some((p) => due.text.includes(p)), '提示不含断签/催促话术');
assert(!reminder.shouldShowInAppReminder({ settings: { ...base, enabled: false }, now, lastShownLocalDate: null, todayRecorded: false, hasCarry: false }).show, '默认关闭态不提示');
assert(!reminder.shouldShowInAppReminder({ settings: { ...base, channel: 'email' }, now, lastShownLocalDate: null, todayRecorded: false, hasCarry: false }).show, '非应用内渠道不提示');
assert(!reminder.shouldShowInAppReminder({ settings: { ...base, pausedUntil: '2026-12-20T00:00:00Z' }, now, lastShownLocalDate: null, todayRecorded: false, hasCarry: false }).show, '暂停期不提示');
assert(!reminder.shouldShowInAppReminder({ settings: base, now, lastShownLocalDate: '2026-12-12', todayRecorded: false, hasCarry: false }).show, '同一本地日不重复提示');
assert(!reminder.shouldShowInAppReminder({ settings: base, now, lastShownLocalDate: null, todayRecorded: true, hasCarry: false }).show, '今天已记录且无接力时不催促');
assert(reminder.shouldShowInAppReminder({ settings: base, now, lastShownLocalDate: null, todayRecorded: true, hasCarry: true }).text.includes('继续'), '有接力任务时提示回到写作');
ok('提醒引擎：默认关/授权/时区到点/每日一次/暂停/温和文案');

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const owner = crypto.randomUUID();
const other = crypto.randomUUID();
try {
  await client.query('insert into users (id) values ($1),($2)', [owner, other]);
  const repo = await import('../lib/repo/reminders.ts');
  const entries = await import('../lib/repo/daily-entries.ts');

  let rejected = false;
  try { await repo.updateReminderSettings(owner, { enabled: true }); } catch { rejected = true; }
  assert(rejected, '开启时未授权渠道被拒');
  rejected = false;
  try { await repo.updateReminderSettings(owner, { enabled: true, channel: 'email' }); } catch { rejected = true; }
  assert(rejected, '邮件/推送等站外渠道被拒');
  rejected = false;
  try { await repo.updateReminderSettings(owner, { enabled: true, channel: 'in_app', time: '25:00' }); } catch { rejected = true; }
  assert(rejected, '非法提醒时间被拒');
  rejected = false;
  try { await repo.updateReminderSettings(owner, { enabled: true, channel: 'in_app', timezone: 'Mars/Olympus' }); } catch { rejected = true; }
  assert(rejected, '非法时区被拒');
  assert((await repo.getReminderSettings(owner)).enabled === false, '被拒的设置没有落库');

  await repo.updateReminderSettings(owner, {
    enabled: true, channel: 'in_app', time: '00:00', timezone: 'Asia/Shanghai', pausedUntil: null,
  });
  assert((await repo.getReminderSettings(owner)).channel === 'in_app', '显式应用内授权已留痕');
  const first = await repo.getInAppReminder(owner, now);
  assert(first.show && first.text === '有空时，给今天留下一笔。', '真库到点返回温和提示');
  // P13.8.9：GET 只判断条件，不落 shown；再读一次仍然符合展示条件。
  assert(first.state === 'eligible', '首次读取状态为 eligible 而非 shown');
  const secondReadBeforeConfirm = await repo.getInAppReminder(owner, now);
  assert(secondReadBeforeConfirm.show === true, '未确认渲染前重复读取仍符合展示条件');
  // 前端确认渲染后才不再提示。
  const testDay = localDateOf(now, 'Asia/Shanghai');
  await repo.confirmReminderShown(owner, testDay);
  const second = await repo.getInAppReminder(owner, now);
  assert(!second.show && second.state === 'shown', '确认曝光后同日不再提示');
  // 重复确认幂等：不产生多行。
  await repo.confirmReminderShown(owner, testDay);
  await repo.confirmReminderShown(owner, testDay);
  const showRows = await client.query(
    'SELECT count(*)::int n FROM daily_reminder_shows WHERE owner_id=$1', [owner],
  );
  assert(showRows.rows[0].n === 1, '重复曝光确认不产生多条记录');
  // 用户关闭后当天不再打扰。
  await repo.dismissReminder(owner, testDay);
  const afterDismiss = await repo.getInAppReminder(owner, now);
  assert(afterDismiss.show === false && afterDismiss.state === 'dismissed', '关闭后当天不再提示');
  assert((await repo.getInAppReminder(other, now)).show === false, '未开启的 owner 不提示');

  await repo.updateReminderSettings(owner, {
    enabled: true, channel: 'in_app', time: '00:00', timezone: 'Asia/Shanghai', pausedUntil: null,
  });
  const paused = await repo.pauseReminder(owner, 3);
  assert(Boolean(paused.pausedUntil && Date.parse(paused.pausedUntil) > now.getTime()), '暂停 3 天已生效');
  assert(!(await repo.getInAppReminder(owner, now)).show, '暂停期真库不提示');
  const closed = await repo.updateReminderSettings(owner, { enabled: false, channel: '' });
  assert(closed.enabled === false && closed.channel === '', '一键关闭清除授权');
  assert(!(await repo.getInAppReminder(owner, now)).show, '关闭后不再提示');

  // 今天已记录且没有继续项时不制造压力。
  await repo.updateReminderSettings(owner, {
    enabled: true, channel: 'in_app', time: '00:00', timezone: 'Asia/Shanghai', pausedUntil: null,
  });
  await client.query('delete from daily_reminder_shows where owner_id=$1', [owner]);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const get = (type) => parts.find((p) => p.type === type)?.value ?? '';
  const realToday = `${get('year')}-${get('month')}-${get('day')}`;
  await entries.createDailyEntry(owner, {
    rawInput: '今天已经留下了一笔。', requestKey: `rem-${crypto.randomUUID()}`, localDate: realToday,
  });
  const afterEntry = await repo.getInAppReminder(owner, now);
  assert(!afterEntry.show && afterEntry.reason === '今天无需打扰', `已记录且不写稿时不催促（实际：${JSON.stringify(afterEntry)}）`);
  ok('真库提醒：授权留痕/每日一次/暂停/关闭/owner 隔离/已记录不打扰');
} finally {
  for (const o of [owner, other]) {
    await client.query('delete from daily_reminder_shows where owner_id=$1', [o]);
    await client.query('delete from habit_activities where owner_id=$1', [o]);
    await client.query('delete from daily_entries where owner_id=$1', [o]);
    await client.query('delete from user_settings where owner_id=$1', [o]);
    await client.query('delete from users where id=$1', [o]);
  }
  await client.end();
}
console.log(`\nP13.6 轻提示回归：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
