/**
 * P12.3 AI 选题发现回归：来源可追溯、资料不足不伪造、去重提示、幂等、保存才入库、任务状态。
 */
import { register } from 'node:module';
register('./ts-test-loader.mjs', import.meta.url);

const discovery = await import('../lib/p12/topic-discovery.ts');
const status = await import('../lib/p12/topic-status.ts');

let passed = 0; let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) { if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); } }

const empty = discovery.discoverTopics({ hits: [], existingTopics: [], works: [] });
assert(empty.insufficient && empty.suggestions.length === 0, '无资料时明确资料不足');
assert(empty.reason.includes('不会凭空生成'), '资料不足文案不伪造基于你的知识');
ok('资料不足：明说且不生成假推荐');

const hit = (id, confirmed, score = 1) => ({
  id, kind: 'idea', projectId: 'p1', projectTitle: '项目A', title: `思想卡${id}`,
  source: 'author', sourceRef: `idea:${id}`, content: 'AI 工具为什么不能自动提高企业效率，因为我见过团队买了工具却没人改流程。',
  objectType: 'claim', status: 'confirmed', relationType: null, relationDirection: null,
  confirmed, version: 'v1', sourceTime: null, createdAt: '2026-01-01T00:00:00Z',
  stale: false, timeliness: 'author-thought', syncStatus: null, score,
});
const found = discovery.discoverTopics({
  hits: [hit('a', true, 2), hit('b', false, 1)],
  existingTopics: [], works: [], limit: 5,
});
assert(!found.insufficient && found.suggestions.length === 1, '同批资料聚合成一条候选，不生成几十条');
const sug = found.suggestions[0];
assert(sug.sources.length === 2 && sug.sources[0].id === 'a', '候选带真实来源 id');
assert(sug.sources.every((s) => s.sourceRef && s.sourceRef.startsWith('idea:')), '每条来源可验证');
assert(sug.claims.some((c) => c.kind === 'confirmed'), '区分作者已确认内容');
assert(sug.claims.some((c) => c.kind === 'hypothesis'), '假设标为待验证，不冒充事实');
assert(sug.evidenceGaps.every((g) => g.endsWith('？')), '证据缺口用问句表述');
ok('来源可追溯：真实 id/Ref、确认态分离、缺口写成问题');

const dup = discovery.discoverTopics({
  hits: [hit('c', true)],
  existingTopics: [{ id: 't1', title: '思想卡c：还有哪些没说清楚？', rawInput: '', dedupeHash: status.topicDedupeHash('思想卡c') }],
  works: [], limit: 5,
});
assert(dup.skippedDuplicates === 1 && dup.suggestions[0].duplicateOf === 't1', '与已有选题接近时只提示重复');
assert(!discovery.canSaveSuggestion(dup.suggestions[0]).ok, '重复候选不能自动保存');
assert(!discovery.canSaveSuggestion({ ...sug, sources: [] }).ok, '无来源候选不能保存');
assert(discovery.canSaveSuggestion(sug).ok, '有来源的候选可保存');
ok('去重与保存闸门：重复/无来源拒绝，只提示不删除');

// ---- 真库：幂等、状态、保存才入选题库 ----
const pg = (await import('pg')).default;
const url = process.env.DATABASE_URL;
assert(!!url, '需要 DATABASE_URL');
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const { applyP12Migrations } = await import('./p12-migrate.mjs');
  await applyP12Migrations(client);
  const owner = '66666666-6666-4666-8666-666666666666';
  const key = `test-${Date.now()}`;
  await client.query('DELETE FROM topic_recommendations WHERE owner_id=$1', [owner]);
  await client.query('DELETE FROM topic_discovery_runs WHERE owner_id=$1', [owner]);
  await client.query('DELETE FROM topics WHERE owner_id=$1', [owner]);

  const { rows: [run] } = await client.query(
    `INSERT INTO topic_discovery_runs (owner_id, request_key, status) VALUES ($1,$2,'running') RETURNING id`,
    [owner, key],
  );
  let conflict = false;
  try {
    await client.query(`INSERT INTO topic_discovery_runs (owner_id, request_key, status) VALUES ($1,$2,'running')`, [owner, key]);
  } catch { conflict = true; }
  assert(conflict, '相同 requestKey 唯一约束阻止重复运行');

  await client.query(
    `UPDATE topic_discovery_runs SET status='done', result_count=1, updated_at=now() WHERE id=$1`, [run.id],
  );
  const { rows: [rec] } = await client.query(
    `INSERT INTO topic_recommendations (owner_id, run_id, title, why, sources_json)
     VALUES ($1,$2,'测试推荐','因为有真实来源',$3::jsonb) RETURNING id, status`,
    [owner, run.id, JSON.stringify(sug.sources)],
  );
  assert(rec.status === 'suggested', '推荐初始为临时建议');

  const { rows: before } = await client.query('SELECT id FROM topics WHERE owner_id=$1', [owner]);
  assert(before.length === 0, '未保存前不进入正式选题库');

  await client.query(
    `UPDATE topic_recommendations SET status='saved', saved_topic_id=$2 WHERE id=$1`,
    [rec.id, '77777777-7777-4777-8777-777777777777'],
  );
  const { rows: savedTopic } = await client.query('SELECT id FROM topics WHERE owner_id=$1', [owner]);
  assert(savedTopic.length === 0, '状态标记本身不创建 Topic（创建由 API 单事务完成）');

  await client.query(`UPDATE topic_recommendations SET status='ignored', feedback='不感兴趣' WHERE id=$1`, [rec.id]);
  const { rows: [afterFeedback] } = await client.query('SELECT status, feedback FROM topic_recommendations WHERE id=$1', [rec.id]);
  assert(afterFeedback.status === 'ignored' && afterFeedback.feedback === '不感兴趣', '轻量反馈记录，不永久否定主题');

  await client.query('DELETE FROM topic_recommendations WHERE owner_id=$1', [owner]);
  await client.query('DELETE FROM topic_discovery_runs WHERE owner_id=$1', [owner]);
  ok('真库：requestKey 幂等、候选非自动入库、反馈轻量可恢复');
} finally {
  await client.end();
}

console.log(`\nP12.3 选题发现回归：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
