/**
 * P13.4 每周思想回顾回归：无记录不编造、要点带来源、反复主题可验证、
 * 保存到 P12 带引用不自动开题、重复生成幂等。真库、自清理。
 */
import { register } from 'node:module';
import pg from 'pg';

register('./ts-test-loader.mjs', import.meta.url);
const weekly = await import('../lib/p13/weekly.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

// 纯函数：无记录不生成总结
const empty = weekly.proposeWeeklyReview([], '2026-12-07', '2026-12-13');
assert(empty.insufficient === true && empty.highlights.length === 0, '无记录显示暂无足够内容，不编造');
const invalid = weekly.validateWeeklyProposal(empty);
assert(invalid.ok, '空周提案通过闸门但不生成内容');

// 反复主题需 ≥2 条不同记录
const entries = [
  { id: 'a', rawInput: '工具效率问题', currentText: '工具效率问题反复出现', localDate: '2026-12-08', entryType: 'question' },
  { id: 'b', rawInput: '又是工具', currentText: '工具还是效率问题', localDate: '2026-12-09', entryType: '' },
];
const filled = weekly.proposeWeeklyReview(entries, '2026-12-07', '2026-12-13');
assert(filled.insufficient === false && filled.highlights.length >= 2, '有记录生成多条要点');
assert(filled.highlights.every((h) => h.sourceEntryIds.length > 0), '每条要点带来源 ID');
const recurring = filled.highlights.find((h) => h.kind === 'recurring');
assert(recurring && recurring.sourceEntryIds.length >= 2, '反复主题基于多条来源');
const badNoSource = weekly.validateWeeklyProposal({ weekStart: 'x', weekEnd: 'y', insufficient: false, highlights: [{ kind: 'overview', text: 'z', sourceEntryIds: [] }] });
assert(!badNoSource.ok, '无来源要点被闸门拒绝');
ok('周回顾引擎：不足不编造、来源可追溯、反复主题可验证、闸门拒无来源');

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const owner = crypto.randomUUID();
const requestKey = `p13w-${crypto.randomUUID()}`;
try {
  await client.query('INSERT INTO user_settings (owner_id, timezone) VALUES ($1,$2)', [owner, 'Asia/Shanghai']);
  const entriesRepo = await import('../lib/repo/daily-entries.ts');
  const reviewsRepo = await import('../lib/repo/weekly-reviews.ts');
  await entriesRepo.createDailyEntry(owner, {
    rawInput: '为什么工具没提高效率？应该重新设计流程。',
    requestKey: `e1-${crypto.randomUUID()}`, localDate: '2026-12-08', entryType: 'idea',
  });
  await entriesRepo.createDailyEntry(owner, {
    rawInput: '工具效率问题的另一个观察。',
    requestKey: `e2-${crypto.randomUUID()}`, localDate: '2026-12-10',
  });

  const r1 = await reviewsRepo.generateWeeklyReview(owner, '2026-12-07', '2026-12-13', requestKey);
  assert(r1.created === true && r1.insufficient === false, '周回顾生成成功');
  assert(r1.highlights.some((h) => h.kind === 'potential'), '含潜在选题要点');
  const r2 = await reviewsRepo.generateWeeklyReview(owner, '2026-12-07', '2026-12-13', requestKey);
  assert(r2.created === false && r2.review.id === r1.review.id, '同 requestKey 幂等返回旧回顾，不重复生成');

  const highlightIdx = r1.highlights.findIndex((h) => h.kind === 'potential');
  const saved = await reviewsRepo.saveReviewHighlightAsTopic(owner, r1.review.id, highlightIdx);
  const topic = await client.query('select raw_input, source_type, source_refs, status from topics where id=$1', [saved.topicId]);
  assert(topic.rows[0].source_type === 'personal_knowledge', '保存到 P12 带个人知识来源类型');
  assert(topic.rows[0].status === 'inbox', '新选题是待整理，未自动开题');
  const refs = topic.rows[0].source_refs;
  assert(Array.isArray(refs) && refs.length > 0 && refs[0].kind === 'daily_entry', '来源引用指向 Daily Entry');
  const tasks = await client.query('select count(*)::int n from writing_outputs where owner_id=$1', [owner]);
  assert(tasks.rows[0].n === 0, '保存选题不自动创建写作任务');

  // 只能保存 potential 类
  let rejected = false;
  try { await reviewsRepo.saveReviewHighlightAsTopic(owner, r1.review.id, 0); } catch { rejected = true; }
  assert(rejected, '非潜在选题要点拒绝保存');
  ok('真库周回顾：生成/幂等/带来源存 P12/不自动开题/类型限制');
} finally {
  await client.query('delete from topics where owner_id=$1', [owner]);
  await client.query('delete from habit_activities where owner_id=$1', [owner]);
  await client.query('delete from weekly_reviews where owner_id=$1', [owner]);
  await client.query('delete from daily_entries where owner_id=$1', [owner]);
  await client.query('delete from user_settings where owner_id=$1', [owner]);
  await client.end();
}

console.log(`\nP13.4 周回顾回归：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
