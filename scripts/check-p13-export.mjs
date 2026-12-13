/**
 * P13.7 作者包 v2 日记往返：原文/编辑/关联/活动/AI 派生/周回顾/提醒设置可导出恢复，
 * 重导幂等；v1 旧包仍可导入；跨 owner 不制造悬空引用。真库、自清理。
 */
import { createHash } from 'node:crypto';
import { register } from 'node:module';
import pg from 'pg';

register('./ts-test-loader.mjs', import.meta.url);
const { OWNER_PROFILE_FORMAT, OWNER_PROFILE_VERSION, parseOwnerProfilePackage } =
  await import('../lib/asset-package/owner-profile.ts');
const { encodeZip, decodeZip } = await import('../lib/asset-package/zip.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const owner = crypto.randomUUID();
const restored = crypto.randomUUID();
const oldOwner = crypto.randomUUID();
try {
  await client.query('insert into users (id) values ($1),($2),($3)', [owner, restored, oldOwner]);
  const entries = await import('../lib/repo/daily-entries.ts');
  const relations = await import('../lib/repo/daily-entry-relations.ts');
  const coach = await import('../lib/repo/daily-coach.ts');
  const reviews = await import('../lib/repo/weekly-reviews.ts');
  const reminders = await import('../lib/repo/reminders.ts');
  const profile = await import('../lib/repo/owner-profile-package.ts');

  await reminders.updateReminderSettings(owner, {
    enabled: true, channel: 'in_app', time: '20:30', timezone: 'Asia/Shanghai', pausedUntil: null,
  });
  const e1Result = await entries.createDailyEntry(owner, {
    rawInput: '工具效率问题反复出现。', requestKey: `exp1-${crypto.randomUUID()}`,
    localDate: '2026-12-08', entryType: 'idea',
  });
  const e1 = e1Result.entry;
  const e2Result = await entries.createDailyEntry(owner, {
    rawInput: '工具还是效率问题，应该重新设计流程。', requestKey: `exp2-${crypto.randomUUID()}`,
    localDate: '2026-12-10',
  });
  const e2 = e2Result.entry;
  await entries.updateDailyEntry(owner, e1.id, { currentText: '工具效率问题反复出现——补上后续判断。' });
  await relations.addEntryRelation(owner, e1.id, 'daily_entry', e2.id, '两条记录指向同一个问题');
  await coach.runDailyCoach(owner, e1.id);
  await reviews.generateWeeklyReview(owner, '2026-12-07', '2026-12-13', `expw-${crypto.randomUUID()}`);

  const exported = await profile.exportOwnerProfilePackage(owner);
  assert(OWNER_PROFILE_VERSION === 2 && exported.summary.version === 2, '导出 manifest 为作者包 v2');
  assert(exported.summary.dailyEntryCount === 2 && exported.summary.dailyEditCount === 1, '摘要含原文与编辑历史计数');
  assert(exported.summary.aiRunCount === 1 && exported.summary.weeklyReviewCount === 1, '摘要含 AI 派生与周回顾计数');
  const files = decodeZip(exported.archive);
  const section = (name) => JSON.parse(files.find((f) => f.name === `${name}.json`).data.toString('utf8'));
  const packedEntries = section('daily_entries');
  assert(packedEntries.length === 2 && packedEntries.some((r) => r.rawInput === '工具效率问题反复出现。'), '原文逐字进包');
  assert(packedEntries.every((r) => !('ownerId' in r)), '包内不写 owner id');
  assert(section('daily_entry_relations').length === 1, '显式关联进包');
  assert(section('habit_activities').some((r) => r.activityType === 'entry_created'), '记录活动进包');
  assert(section('daily_entry_ai_runs')[0].sourceKind === 'deterministic', 'AI 派生的来源状态进包');
  assert(section('weekly_reviews')[0].sourceEntryIds.length === 2, '周回顾来源进包');
  assert(section('user_settings')[0].reminderChannel === 'in_app', '提醒渠道授权进包');
  ok('导出：v2 日记原文/关联/活动/派生/周回顾/设置齐全且无 owner 明文');

  const result = await profile.importOwnerProfilePackage(restored, exported.archive);
  assert(result.ok === true, `空账号导入应成功：${result.reason ?? ''}`);
  assert(result.imported.dailyEntries === 2 && result.imported.weeklyReviews === 1, '记录与周回顾成功回灌');
  const newEntries = await client.query('select id, request_key, raw_input, current_text from daily_entries where owner_id=$1', [restored]);
  assert(newEntries.rows.length === 2 && newEntries.rows.some((r) => r.raw_input === '工具效率问题反复出现。'), '新账号原文逐字恢复');
  const oldIds = new Set(packedEntries.map((r) => r.id));
  assert(newEntries.rows.every((r) => !oldIds.has(r.id)), '导入端重新生成 id，避免跨账号主键冲突');
  const newReview = await client.query('select source_entry_ids from weekly_reviews where owner_id=$1', [restored]);
  const ids = new Set(newEntries.rows.map((r) => r.id));
  assert(newReview.rows[0].source_entry_ids.every((id) => ids.has(id)), '周回顾来源引用已重映射到新记录');
  const newRelations = await client.query('select count(*)::int n from daily_entry_relations where owner_id=$1', [restored]);
  assert(newRelations.rows[0].n === 1, '两端都是日记的关联被重建，不留悬空');
  const newAi = await client.query('select count(*)::int n from daily_entry_ai_runs where owner_id=$1', [restored]);
  const newEdits = await client.query('select count(*)::int n from daily_entry_edits where owner_id=$1', [restored]);
  const newSettings = await client.query('select timezone, reminder_time, reminder_channel from user_settings where owner_id=$1', [restored]);
  assert(newAi.rows[0].n === 1 && newEdits.rows[0].n === 1, 'AI 派生与编辑历史一并恢复');
  assert(newSettings.rows[0].reminder_time === '20:30' && newSettings.rows[0].reminder_channel === 'in_app', '时区与显式授权设置恢复');
  ok('导入：按 requestKey 幂等回灌，来源重映射，设置与派生完整');

  const again = await profile.importOwnerProfilePackage(restored, exported.archive, { authorized: true });
  assert(again.ok === true && again.imported.dailyEntries === 0, '重复导入不产生重复记录');
  assert(again.report.conflicts.some((c) => c.includes('已存在')), '重复导入逐条写冲突报告');
  assert((await client.query('select count(*)::int n from daily_entries where owner_id=$1', [restored])).rows[0].n === 2, '重导后记录数不变');
  ok('幂等：重导不覆盖原文、不刷重复数据');

  // v1 旧包仍可解析导入，缺节按空，不静默丢字段。
  const v1Sections = {
    profile_meta: [{ ownerFingerprint: 'v1-test', exportedAt: new Date().toISOString() }],
    style_preferences: [{ dimension: 'voice', mode: 'preferred', value: { text: '克制' }, status: 'preferred' }],
  };
  const v1Entries = Object.entries(v1Sections).map(([name, rows]) => ({
    name: `${name}.json`, data: Buffer.from(JSON.stringify(rows), 'utf8'),
  }));
  const v1Manifest = {
    format: OWNER_PROFILE_FORMAT, version: 1, kind: 'owner-profile',
    exportedAt: new Date().toISOString(), ownerFingerprint: 'v1-test',
    sections: v1Entries.map((entry) => ({
      name: entry.name.replace(/\.json$/, ''),
      count: JSON.parse(entry.data.toString()).length,
      sha256: sha256(entry.data.toString('utf8')),
    })),
  };
  const v1Archive = encodeZip([
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(v1Manifest), 'utf8') }, ...v1Entries,
  ]);
  const parsedV1 = parseOwnerProfilePackage(v1Archive);
  assert(parsedV1.ok === true && parsedV1.version === 1, 'v1 旧包解析成功且缺节按空');
  const oldImport = await profile.importOwnerProfilePackage(oldOwner, v1Archive);
  assert(oldImport.ok === true && oldImport.imported.preferences === 1, 'v1 旧包可导入空账号');
  assert((await client.query('select count(*)::int n from daily_entries where owner_id=$1', [oldOwner])).rows[0].n === 0, 'v1 包不凭空造日记数据');
  ok('兼容：v1 旧包缺节按空，不静默丢字段');
} finally {
  const tables = [
    'daily_entry_ai_runs', 'daily_entry_edits', 'daily_entry_relations', 'habit_activities',
    'weekly_reviews', 'daily_reminder_shows', 'daily_entries', 'user_settings',
  ];
  for (const o of [owner, restored, oldOwner]) {
    for (const table of tables) {
      await client.query(`delete from ${table} where owner_id=$1`, [o]).catch(() => undefined);
    }
    await client.query('delete from users where id=$1', [o]).catch(() => undefined);
  }
  await client.end();
}
console.log(`\nP13.7 作者包往返回归：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
