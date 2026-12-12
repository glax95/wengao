/**
 * P9.3 混合检索评测：用注入式固定集跑 30 条中文查询，不依赖知识源落库内容。
 * 开头只应用 P9 自己的可回滚迁移；不读/改 0001-0008 的 checksum。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const { applyP9Migrations } = await import('./p9-migrate.mjs');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

// 测试脚本开头应用 P9 迁移（幂等；历史迁移不碰）。
const migrateClient = new pg.Client({ connectionString: dbUrl });
await migrateClient.connect();
try {
  await applyP9Migrations(migrateClient);
  ok('P9 迁移幂等就位');
} finally {
  await migrateClient.end();
}

const { searchKnowledge, queryTokens, RELEVANCE_SCORE_THRESHOLD } = await import('../lib/agent/research.ts');
const fixture = JSON.parse(readFileSync(path.resolve(process.cwd(), 'scripts/data/p9-retrieval.json'), 'utf8'));
const OWNER = crypto.randomUUID();
const PROJECT = crypto.randomUUID();

const docById = new Map(fixture.documents.map((doc) => [doc.id, doc]));
const sources = fixture.documents.map((doc) => ({
  id: doc.id,
  ownerId: OWNER,
  projectId: null,
  name: `固定资料-${doc.id}`,
  kind: doc.sourceKind,
  content: doc.text,
  enabled: true,
  syncStatus: doc.syncStatus ?? 'registered',
  syncError: doc.syncError ?? '',
  lastSyncedAt: doc.lastSyncedAt ?? null,
  sourceTime: doc.sourceTime ?? null,
}));
const chunks = fixture.documents.map((doc) => ({
  id: `chunk-${doc.id}`,
  sourceId: doc.id,
  ownerId: OWNER,
  projectId: null,
  chunkIndex: 0,
  content: doc.text,
  sourceTime: doc.sourceTime ?? null,
  tokens: queryTokens(doc.text),
}));
const injected = { ownsProject: true, sources, cards: [], chunks };

async function run(query, options = {}) {
  return searchKnowledge(OWNER, PROJECT, query, { injected, limit: 5, ...options });
}

function evaluate(records) {
  let precisionSum = 0;
  let recallSum = 0;
  let reciprocalSum = 0;
  let sourceCorrect = 0;
  let sourceTotal = 0;
  let counterHit = 0;
  let counterTotal = 0;
  for (const record of records) {
    const ids = record.hits.map((hit) => hit.sourceRef);
    const relevantHits = ids.filter((id) => record.relevant.includes(id)).length;
    precisionSum += relevantHits / 5;
    recallSum += record.relevant.length ? relevantHits / record.relevant.length : 0;
    const rank = ids.findIndex((id) => record.relevant.includes(id)) + 1;
    reciprocalSum += rank ? 1 / rank : 0;
    for (const hit of record.hits) {
      sourceTotal += 1;
      const doc = docById.get(hit.sourceRef);
      if (doc && hit.sourceName && hit.wrappedContent && hit.content.includes(doc.text.slice(8, 16))) sourceCorrect += 1;
    }
    counterTotal += record.counter.length;
    counterHit += ids.filter((id) => record.counter.includes(id)).length;
  }
  const n = records.length || 1;
  return {
    precisionAt5: precisionSum / n,
    recallAt5: recallSum / n,
    mrr: reciprocalSum / n,
    citationAccuracy: sourceTotal ? sourceCorrect / sourceTotal : 0,
    counterRecall: counterTotal ? counterHit / counterTotal : 0,
  };
}

const baselineRecords = [];
const hybridRecords = [];
for (const item of fixture.queries) {
  const baseline = await run(item.query, { enableBm25: false });
  const hybrid = await run(item.query);
  baselineRecords.push({ ...item, hits: baseline.hits });
  hybridRecords.push({ ...item, hits: hybrid.hits });

  for (const hit of hybrid.hits) {
    assert(Boolean(hit.sourceRef && hit.sourceName && hit.wrappedContent), `每条命中必须可追溯来源：${item.query}`);
    assert(docById.has(hit.sourceRef), `命中出处必须在固定集内：${hit.sourceRef}`);
    const doc = docById.get(hit.sourceRef);
    if (doc?.sourceKind === 'api') {
      const expected = doc.syncStatus === 'synced' && doc.lastSyncedAt ? 'synced' : doc.syncStatus ?? 'registered';
      assert(hit.syncStatus === expected, `API 源状态必须与 sync_status 一致：${hit.sourceRef}`);
      if (!doc.lastSyncedAt) assert(hit.syncStatus !== 'synced', '无抓取时间不得显示 synced');
    }
    if (item.irrelevant.includes(hit.sourceRef)) {
      assert(
        hit.evidenceRole === 'irrelevant' || hit.score < RELEVANCE_SCORE_THRESHOLD,
        `高重合噪音不得当有效论据：${hit.sourceRef}`,
      );
    }
  }
  const counterHits = hybrid.hits.filter((hit) => item.counter.includes(hit.sourceRef));
  for (const hit of counterHits) {
    assert(hit.counter.length > 0, `反证命中必须带显式反证：${hit.sourceRef}`);
    assert(hit.matchKind === 'bm25' || hit.matchKind === 'keyword', '反证命中须有可解释命中方式');
  }
}
ok('30 条查询：来源可追溯 / 噪音降级 / API 状态一致');

// 无分块时行为退回关键词检索：命中顺序与得分逐条一致。
for (const item of fixture.queries.slice(0, 5)) {
  const baseline = await run(item.query, { enableBm25: false });
  const fallback = await run(item.query, { injected: { ...injected, chunks: [] } });
  assert(
    JSON.stringify(baseline.hits.map((h) => [h.sourceRef, h.score])) ===
      JSON.stringify(fallback.hits.map((h) => [h.sourceRef, h.score])),
    `无 knowledge_chunks 时应退回原关键词检索：${item.query}`,
  );
}
ok('空分块回退：与关键词基线逐条一致');

const baseline = evaluate(baselineRecords);
const hybrid = evaluate(hybridRecords);
console.log('[p9-search] baseline', JSON.stringify(baseline));
console.log('[p9-search] hybrid  ', JSON.stringify(hybrid));

assert(hybrid.precisionAt5 >= baseline.precisionAt5, 'Precision@5 不得下降');
assert(hybrid.recallAt5 >= baseline.recallAt5, 'Recall@5 不得下降');
assert(hybrid.citationAccuracy >= baseline.citationAccuracy, '来源引用准确率不得下降');
assert(hybrid.counterRecall >= baseline.counterRecall, '反证召回率不得下降');
assert(
  hybrid.mrr > baseline.mrr || hybrid.recallAt5 > baseline.recallAt5,
  '混合检索须在 MRR 或 Recall@5 上有严格提升',
);
ok('混合排序在固定集上严格提升且其余指标不下降');
console.log('PASS: P9.3 可评估混合检索全部断言通过');
