/**
 * P13.8.4 周回顾版本/历史/来源追溯 + P13.8.5 选题保存幂等回归。真库、自清理。
 */
import { register } from 'node:module';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

register('./ts-test-loader.mjs', import.meta.url);
const reviews = await import('../lib/repo/weekly-reviews.ts');
const entries = await import('../lib/repo/daily-entries.ts');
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
const weekStart = '2026-12-07';
const weekEnd = '2026-12-13';
try {
  await client.query('INSERT INTO users (id) VALUES ($1) ON CONFLICT DO NOTHING', [owner]);

  // ---------- 首版：来源指纹与来源版本快照 ----------
  await entries.createDailyEntry(owner, {
    rawInput: '工具效率问题反复出现。', requestKey: `w1-${randomUUID()}`, localDate: '2026-12-08',
  });
  // 触发 potential 类要点：含「认为/应该」等主张性表达（P13.4 判定条件）
  await entries.createDailyEntry(owner, {
    rawInput: '我认为企业采购 AI 工具不等于真正落地，应该先改流程。',
    requestKey: `w1b-${randomUUID()}`, localDate: '2026-12-08', entryType: 'idea',
  });
  const v1 = await reviews.generateWeeklyReview(owner, weekStart, weekEnd, `r1-${randomUUID()}`);
  assert(v1.created === true && v1.review.version === 1, '首次生成版本 1');
  assert(v1.review.sourceFingerprint.length > 0, '保存来源指纹');
  assert((v1.review.sourceVersions).length === 2, '保存全部来源版本快照');
  ok('首版保存来源指纹与来源版本');

  // ---------- 指纹未变：不重复生成 ----------
  const reuse = await reviews.generateWeeklyReview(owner, weekStart, weekEnd, `r2-${randomUUID()}`);
  assert(reuse.created === false, '来源未变时不再生成新版本');
  assert(reuse.reusedByFingerprint === true, '标记为按指纹复用');
  assert(reuse.review.id === v1.review.id, '复用同一份回顾');
  ok('来源未变化时复用，不重复消耗');

  // ---------- 新增来源后：生成新版本，旧版保留 ----------
  await entries.createDailyEntry(owner, {
    rawInput: '工具真能解决问题吗？值得继续追问。', requestKey: `w2-${randomUUID()}`, localDate: '2026-12-09',
  });
  const v2 = await reviews.generateWeeklyReview(owner, weekStart, weekEnd, `r3-${randomUUID()}`);
  assert(v2.created === true, '来源变化后生成新版本');
  assert(v2.review.version === 2, '版本号递增到 2');
  assert(v2.review.sourceFingerprint !== v1.review.sourceFingerprint, '来源变化导致指纹变化');
  ok('来源新增后生成新版本');

  // ---------- 两个版本都能读到完整内容 ----------
  const detail2 = await reviews.getWeeklyReviewDetail(owner, v2.review.id);
  assert(detail2.versions.length === 2, '同周可列出两个版本');
  assert(detail2.review.highlights.length > 0, '新版有完整要点');
  const detail1 = await reviews.getWeeklyReviewDetail(owner, v1.review.id);
  assert(detail1.review.version === 1, '旧版仍可完整读取');
  ok('新旧版本都可打开完整内容');

  // ---------- 来源可追溯：定位到具体记录 ----------
  assert(detail2.sources.length >= 2, '来源列表包含全部来源');
  assert(detail2.sources.every((s) => s.status === 'unchanged' || s.status === 'changed' || s.status === 'deleted'), '来源有明确状态');
  assert(detail2.sources.every((s) => s.available === true), '来源均可用');
  ok('每条来源可定位到原始记录并标注状态');

  // ---------- 来源被软删除：如实标注 ----------
  const sourceId = detail2.sources[0].entryId;
  await entries.deleteDailyEntry(owner, sourceId);
  const afterDelete = await reviews.getWeeklyReviewDetail(owner, v2.review.id);
  const deletedSrc = afterDelete.sources.find((s) => s.entryId === sourceId);
  assert(deletedSrc.status === 'deleted' && deletedSrc.excerpt === null, '软删除来源标为 deleted 且不伪造内容');
  assert(deletedSrc.available === false, '软删除来源不可用');
  ok('来源软删除后明确标注，不伪造仍可访问');

  // ---------- 来源内容修改：旧版标注 changed ----------
  const otherSrc = detail2.sources.find((s) => s.entryId !== sourceId && s.available);
  if (otherSrc) {
    await entries.updateDailyEntry(owner, otherSrc.entryId, { currentText: '改过的内容，和回顾时不同。' });
    const afterChange = await reviews.getWeeklyReviewDetail(owner, v2.review.id);
    const changed = afterChange.sources.find((s) => s.entryId === otherSrc.entryId);
    assert(changed.status === 'changed', '内容修改后旧版标为 changed（基于旧版本生成）');
    ok('来源内容变化后，旧版本如实说明基于旧版本生成');
  }

  // ---------- 选题保存幂等（P13.8.5） ----------
  const potentialIndex = (v2.review.highlights ?? []).findIndex((h) => h.kind === 'potential');
  if (potentialIndex >= 0) {
    const first = await reviews.saveReviewHighlightAsTopic(owner, v2.review.id, potentialIndex);
    assert(first.reused === false, '首次保存为新建');
    const second = await reviews.saveReviewHighlightAsTopic(owner, v2.review.id, potentialIndex);
    assert(second.reused === true, '重复保存标记为复用');
    assert(second.topicId === first.topicId, '重复保存返回同一 Topic');
    assert(second.highlightKey === first.highlightKey, 'highlightKey 稳定');
    const topicCount = (await client.query('SELECT count(*)::int n FROM topics WHERE owner_id=$1', [owner])).rows[0].n;
    assert(topicCount === 1, '重复保存只创建一个 Topic');
    ok('同一 Highlight 重复保存幂等，只创建一个选题');

    // 并发保存
    const linksBefore = (await client.query('SELECT count(*)::int n FROM weekly_review_topics WHERE owner_id=$1', [owner])).rows[0].n;
    await Promise.all([
      reviews.saveReviewHighlightAsTopic(owner, v2.review.id, potentialIndex),
      reviews.saveReviewHighlightAsTopic(owner, v2.review.id, potentialIndex),
      reviews.saveReviewHighlightAsTopic(owner, v2.review.id, potentialIndex),
    ]);
    const linksAfter = (await client.query('SELECT count(*)::int n FROM weekly_review_topics WHERE owner_id=$1', [owner])).rows[0].n;
    assert(linksAfter === linksBefore, '并发保存不产生重复关系行');
    ok('同一 Highlight 并发保存幂等');

    // 关系列表带目标可用性
    const links = await reviews.listReviewTopicLinks(owner, v2.review.id);
    assert(links.length >= 1, '关系列表非空');
    assert(links[0].topicTitle && links[0].available === true, '关系展示目标标题且可用');
    ok('关系列表展示目标标题与可用性');

    // 合并到已有选题：不新建 Topic
    const potentialOther = (v2.review.highlights ?? []).findIndex((h, i) => h.kind === 'potential' && i !== potentialIndex);
    if (potentialOther >= 0) {
      const topicsBefore = (await client.query('SELECT count(*)::int n FROM topics WHERE owner_id=$1', [owner])).rows[0].n;
      const merged = await reviews.saveReviewHighlightAsTopic(owner, v2.review.id, potentialOther, {
        mergeIntoTopicId: first.topicId,
      });
      assert(merged.action === 'merged', '合并动作为 merged');
      assert(merged.topicId === first.topicId, '合并到指定选题');
      const topicsAfter = (await client.query('SELECT count(*)::int n FROM topics WHERE owner_id=$1', [owner])).rows[0].n;
      assert(topicsAfter === topicsBefore, '合并不新建 Topic');
      ok('合并到已有选题只建关联，不重复创建');
    }

    // 目标 Topic 归档后：关系仍在但标为不可用
    await client.query("UPDATE topics SET archived_at = now() WHERE id = $1", [first.topicId]);
    const linksAfterArchive = await reviews.listReviewTopicLinks(owner, v2.review.id);
    const archivedLink = linksAfterArchive.find((l) => l.topicId === first.topicId);
    assert(archivedLink.status === 'archived' && archivedLink.available === false, '目标归档后标注 archived 且不可用');
    const relStill = (await client.query('SELECT count(*)::int n FROM weekly_review_topics WHERE owner_id=$1', [owner])).rows[0].n;
    assert(relStill >= 1, '目标归档不删除关系行（策略：保留并可追溯）');
    ok('目标选题归档后关系保留并明确标注状态');
  } else {
    console.log('SKIP: 本周没有 potential 类要点，跳过选题幂等段');
  }

  // ---------- 反馈不改原文 ----------
  const beforeText = (await client.query('SELECT current_text FROM daily_entries WHERE owner_id=$1 ORDER BY created_at LIMIT 1', [owner])).rows[0].current_text;
  await reviews.addReviewFeedback(owner, v2.review.id, 'k1', 'inaccurate', '这条不准确');
  const afterText = (await client.query('SELECT current_text FROM daily_entries WHERE owner_id=$1 ORDER BY created_at LIMIT 1', [owner])).rows[0].current_text;
  assert(beforeText === afterText, '反馈不修改原始记录');
  const fbRow = (await client.query('SELECT feedback FROM weekly_reviews WHERE id=$1', [v2.review.id])).rows[0].feedback;
  assert(Array.isArray(fbRow) && fbRow.length === 1 && fbRow[0].verdict === 'inaccurate', '反馈落在回顾自身');
  ok('作者反馈只记在回顾上，不改原始记录');

  // ---------- 强制刷新产生新版本 ----------
  const v3 = await reviews.generateWeeklyReview(owner, weekStart, weekEnd, `r4-${randomUUID()}`, { force: true });
  assert(v3.created === true && v3.review.version === 3, '强制刷新产生新版本');
  const allVersions = await reviews.getWeeklyReviewDetail(owner, v3.review.id);
  assert(allVersions.versions.length === 3, '三个版本全部保留');
  ok('强制重新生成产生新版本，旧版本不丢');
} finally {
  await client.query('DELETE FROM weekly_review_topics WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM weekly_reviews WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM habit_activities WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM daily_entry_edits WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM daily_entries WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM topics WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM user_settings WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM users WHERE id = $1', [owner]);
  await client.end();
}

console.log(`\nP13.8.4/5 回顾版本与选题幂等回归：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
