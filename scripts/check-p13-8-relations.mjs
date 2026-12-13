/**
 * P13.8.6 记录关系闭环与软删除保护 + P13.8.10 输入与日期校验统一回归。
 * 真库、自清理。
 */
import { register } from 'node:module';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

register('./ts-test-loader.mjs', import.meta.url);
const entries = await import('../lib/repo/daily-entries.ts');
const relations = await import('../lib/repo/daily-entry-relations.ts');
const coach = await import('../lib/repo/daily-coach.ts');
const topics = await import('../lib/repo/topics.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}
async function expectReject(fn, msg) {
  let err = null;
  try { await fn(); } catch (error) { err = error; }
  assert(err !== null, msg);
  return err;
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const owner = randomUUID();
try {
  await client.query('INSERT INTO users (id) VALUES ($1) ON CONFLICT DO NOTHING', [owner]);

  // ---------- 关联：新增、展示标题、语义、解除 ----------
  const created = await entries.createDailyEntry(owner, { rawInput: '企业真正的问题是流程没有改变。', requestKey: `rel-${randomUUID()}` });
  const entry = created.entry;
  const topic = await topics.createTopic(owner, { rawInput: '为什么企业买了工具却没有改变', sourceType: 'manual_capture' });

  const rel = await relations.addEntryRelation(owner, entry.id, 'topic', topic.id, '这条记录是这个选题的来源', 'developed_into');
  assert(rel.semantic === 'developed_into', '关系语义落库为 developed_into');
  ok('关系创建成功并保存语义');

  const view = await relations.listEntryRelations(owner, entry.id);
  assert(view.length === 1, '列出 1 条关联');
  assert(view[0].targetTitle && view[0].targetTitle.length > 0, '关联展示目标标题而不是 UUID');
  assert(view[0].available === true, '有效目标标记为可用');
  assert(view[0].semanticLabel === '发展为选题', '语义有中文标签');
  ok('关联列表带可读标题、状态与语义标签');

  // 解除关联不删目标
  await relations.removeEntryRelation(owner, rel.id);
  const afterRemove = await relations.listEntryRelations(owner, entry.id);
  assert(afterRemove.length === 0, '解除后关联为空');
  const topicStill = await topics.getTopic(owner, topic.id);
  assert(topicStill !== null, '解除关联不删除目标选题');
  ok('解除关联只删关联行，不删目标对象');

  // 幂等：重复关联同目标返回同一行
  const rel2 = await relations.addEntryRelation(owner, entry.id, 'topic', topic.id, '', 'source_of');
  const rel2Again = await relations.addEntryRelation(owner, entry.id, 'topic', topic.id, '', 'source_of');
  assert(rel2.id === rel2Again.id, '重复关联幂等返回同一行');
  ok('重复建立同一关联幂等');

  // ---------- 输入校验（P13.8.10） ----------
  await expectReject(() => relations.addEntryRelation(owner, entry.id, 'topic', 'not-a-uuid', ''), '非法 targetId 被拒绝');
  await expectReject(() => relations.addEntryRelation(owner, entry.id, 'bad_kind', topic.id, ''), '非法关联类型被拒绝');
  await expectReject(() => relations.addEntryRelation(owner, entry.id, 'topic', entry.id, ''), '不能关联到记录自身');
  await expectReject(() => relations.removeEntryRelation(owner, 'not-a-uuid'), '非法 relationId 被拒绝');
  ok('关联接口严格校验 ID 格式、类型与自关联');

  await expectReject(() => entries.updateDailyEntry(owner, entry.id, { entryType: 'not_a_type' }), '非法 entryType 被拒绝');
  await expectReject(() => entries.updateDailyEntry(owner, entry.id, { currentText: '   ' }), '空正文编辑被拒绝');
  await expectReject(() => entries.updateDailyEntry(owner, entry.id, { currentText: 'x'.repeat(20001) }), '超长正文被拒绝');
  await expectReject(() => entries.getDailyEntryDetail(owner, 'not-a-uuid'), '非法 entryId 查询被拒绝');
  ok('编辑接口校验枚举、长度与 ID 格式');

  // 未来日期
  await expectReject(
    () => entries.createDailyEntry(owner, { rawInput: '未来的记录', requestKey: `fut-${randomUUID()}`, localDate: '2099-01-01' }),
    '未来日期被拒绝',
  );
  // 非法时区不阻断记录（回退到现有设置）
  const withBadTz = await entries.createDailyEntry(owner, {
    rawInput: '带非法时区的记录', requestKey: `badtz-${randomUUID()}`, timezone: 'Not/AZone',
  });
  assert(withBadTz.outcome === 'created', '非法时区不阻断记录保存');
  ok('未来日期被拒；非法时区不阻断记录');

  // 跨 owner 关联拒绝
  const otherOwner = randomUUID();
  await client.query('INSERT INTO users (id) VALUES ($1) ON CONFLICT DO NOTHING', [otherOwner]);
  await expectReject(
    () => relations.addEntryRelation(otherOwner, entry.id, 'topic', topic.id, ''),
    '其他 owner 不能给我记录加关联',
  );
  ok('跨 owner 关联被拒绝');

  // ---------- 软删除保护（P13.8.6 §7.3） ----------
  await entries.deleteDailyEntry(owner, entry.id);
  const delErr1 = await expectReject(() => coach.runDailyCoach(owner, entry.id), '软删除后不能调用教练整理');
  assert(delErr1.name === 'DailyEntryAccessError', '教练整理抛访问错误');
  await expectReject(() => coach.listDailyCoachRuns(owner, entry.id), '软删除后不能读取整理历史');
  await expectReject(
    () => relations.addEntryRelation(owner, entry.id, 'topic', topic.id, ''),
    '软删除后不能新增关联',
  );
  await expectReject(() => entries.updateDailyEntry(owner, entry.id, { currentText: '试图改动' }), '软删除后不能编辑');
  await expectReject(() => entries.getDailyEntryDetail(owner, entry.id), '软删除后详情 404');
  await expectReject(() => entries.requireActiveEntry(owner, entry.id), '统一活跃校验拒绝软删除记录');
  ok('软删除记录拒绝教练、历史、关联、编辑、详情全部写读操作');

  // 已有关联不因软删除丢失（行仍在），但不对外可见
  const rawRelCount = (await client.query('SELECT count(*)::int n FROM daily_entry_relations WHERE owner_id=$1 AND entry_id=$2', [owner, entry.id])).rows[0].n;
  assert(rawRelCount >= 1, '软删除不清除已有关系行');
  const topicAfterDelete = await topics.getTopic(owner, topic.id);
  assert(topicAfterDelete !== null, '删除记录不误删被关联的选题');
  ok('软删除不清关联行、不误删目标对象');

  // ---------- 恢复语义 ----------
  // 现有产品无「恢复」入口；此处验证恢复后关系是否自动可见，作为策略基线。
  await client.query('UPDATE daily_entries SET deleted_at = NULL WHERE id = $1', [entry.id]);
  const restoredView = await relations.listEntryRelations(owner, entry.id);
  assert(restoredView.length >= 1, '恢复记录后既有关系仍可见（关系行保留策略）');
  const activeAgain = await entries.requireActiveEntry(owner, entry.id);
  assert(activeAgain.id === entry.id, '恢复后重新通过活跃校验');
  ok('恢复记录后关系与可见性按设计恢复');

  // 清理另一 owner
  await client.query('DELETE FROM users WHERE id = $1', [otherOwner]);
} finally {
  await client.query('DELETE FROM habit_activities WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM daily_entry_edits WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM daily_entry_relations WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM daily_entry_ai_runs WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM daily_entries WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM topics WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM user_settings WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM users WHERE id = $1', [owner]);
  await client.end();
}

console.log(`\nP13.8.6/10 关系与校验回归：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
