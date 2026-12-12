/**
 * P10.2 文章知识反向沉淀回归（纯函数 + 真库，不调模型）。
 * 覆盖：逐字定位、不摘要改写、查重幂等、作者确认/拒绝/修改、owner 隔离、不自动落资产。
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
const { applyP10Migrations } = await import('./p10-migrate.mjs');
const { extractCandidates, isDuplicateText } = await import('../lib/knowledge/extract.ts');
const {
  saveExtractionCandidates, listExtractionCandidates, decideExtractionCandidate,
} = await import('../lib/repo/asset-extraction.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

const chapterId = crypto.randomUUID();
const body = [
  '我认为程序员应该先把问题写清楚再动手写代码。',
  '有一次我在项目里踩过坑，后来才发现根因是需求没定。',
  '数据显示这个比例超过三成，需要重新核对来源。',
  '但是反例也存在，小团队并不一定适用。',
  '我喜欢在动笔前先给作者看一版结构。',
].join('\n');
const candidates = extractCandidates({ chapterId, title: '怎么开始写作', body, existingContents: [] });
assert(candidates.length >= 4, '抽到多条候选');
assert(candidates.every((c) => c.quote === body.slice(c.offset, c.offset + c.length)), '每条候选保留逐字定位');
assert(candidates.every((c) => c.content === c.quote), '正文逐字保留，不摘要不改写');
assert(new Set(candidates.map((c) => c.objectType)).size >= 3, '多类思想对象被识别');
assert(candidates.some((c) => c.objectType === 'claim') && candidates.some((c) => c.objectType === 'counter'), '观点与反例都被识别');
ok('候选抽取：逐字定位 / 不改写 / 多类别识别');

const existing = candidates.map((c) => c.content);
const again = extractCandidates({ chapterId, title: '怎么开始写作', body, existingContents: existing });
assert(again.length === 0, '同一句不重复抽取');
assert(isDuplicateText('我认为程序员应该先把问题写清楚再动手写代码', existing), '规范化后高度重合视为重复');
assert(!isDuplicateText('完全不同的另一句关于天气的话', existing), '无关文本不算重复');
ok('查重：重复句不产新候选，无关句不误杀');

const client = new pg.Client({ connectionString: dbUrl });
await client.connect();
await applyP10Migrations(client);
const owner = crypto.randomUUID();
const attacker = crypto.randomUUID();
const project = crypto.randomUUID();

try {
  await client.query('insert into users (id) values ($1),($2)', [owner, attacker]);
  await client.query('insert into projects (id, owner_id, title) values ($1,$2,$3)', [project, owner, 'P10沉淀测试']);
  await client.query('insert into chapters (id, project_id, idx, title, claim, body) values ($1,$2,1,$3,$4,$5)',
    [chapterId, project, '怎么开始写作', '主张', body]);

  const first = await saveExtractionCandidates({
    ownerId: owner, projectId: project, chapterId, chapterTitle: '怎么开始写作', chapterBody: body, candidates,
  });
  assert(first === candidates.length, '候选首次全部落库');
  const second = await saveExtractionCandidates({
    ownerId: owner, projectId: project, chapterId, chapterTitle: '怎么开始写作', chapterBody: body, candidates,
  });
  assert(second === 0, '重复运行不产生重复候选');
  ok('候选落库：dedupe_key 幂等');

  const pending = await listExtractionCandidates(owner, project, 'pending');
  assert(pending.length === candidates.length, '候选默认 pending，不是资产');
  const claim = pending.find((c) => c.objectType === 'claim');
  const counter = pending.find((c) => c.objectType === 'counter');
  const preference = pending.find((c) => c.objectType === 'preference');

  const { cardId } = await decideExtractionCandidate({
    ownerId: owner, candidateId: claim.id, decision: 'confirmed',
  });
  const cards = await client.query('select id, content, source, source_ref, object_type, status, confirmed_ref from idea_cards where id=$1', [cardId]);
  assert(cards.rows.length === 1 && cards.rows[0].status === 'confirmed' && cards.rows[0].source === 'user', '作者确认才落 confirmed 思想资产');
  assert(cards.rows[0].source_ref === `chapter:${chapterId}@${claim.segmentOffset}`, '资产保留章节与 offset 原文位置');
  assert(cards.rows[0].content === claim.quote, '落库内容与作者原文一致');

  await decideExtractionCandidate({ ownerId: owner, candidateId: counter.id, decision: 'rejected', reason: '这不是普遍现象' });
  assert((await listExtractionCandidates(owner, project, 'rejected')).length === 1, '拒绝原因保留在候选上');
  const rejectedCards = await client.query('select count(*)::int as n from idea_cards where project_id=$1', [project]);
  assert(rejectedCards.rows[0].n === 1, '拒绝不落思想资产');

  const edited = '我喜欢在动笔前先给作者看一版结构（作者 2026 修订）。';
  const modified = await decideExtractionCandidate({
    ownerId: owner, candidateId: preference.id, decision: 'modified', content: edited, reason: '作者亲自补了时间',
  });
  const editedCard = await client.query('select content from idea_cards where id=$1', [modified.cardId]);
  assert(editedCard.rows[0].content === edited, '作者修改后的正文落库');
  const stillOriginal = await listExtractionCandidates(owner, project);
  assert(stillOriginal.find((c) => c.id === preference.id).quote === preference.quote, '修改后原始 quote 仍保留，可回溯');
  assert(await decideExtractionCandidate({ ownerId: owner, candidateId: claim.id, decision: 'confirmed' }) === null, '已处置候选不可再改');
  ok('作者处置：确认落资产 / 拒绝不落库 / 修改保留原文 / 处置幂等');

  assert(await decideExtractionCandidate({ ownerId: attacker, candidateId: counter.id, decision: 'confirmed' }) === null, '跨 owner 处置候选被拒');
  let listBlocked = false;
  try { await listExtractionCandidates(attacker, project); } catch { listBlocked = true; }
  assert(listBlocked, '跨 owner 查询候选被拒');
  ok('owner 隔离：跨用户读写均被拒');

  console.log('ALL PASS: P10.2 文章知识反向沉淀回归通过');
} finally {
  await client.query('delete from idea_cards where project_id=$1', [project]);
  await client.query('delete from asset_extraction_suggestions where project_id=$1', [project]);
  await client.query('delete from chapters where project_id=$1', [project]);
  await client.query('delete from projects where owner_id=$1', [owner]);
  for (const o of [owner, attacker]) await client.query('delete from users where id=$1', [o]);
  await client.end();
}
