/**
 * P15.2 思想关系与变化追踪回归（真库 + 纯函数）。
 *
 * 覆盖需求 §25.4：复用七类关系、AI 建议标未确认、作者真实事件凭据确认、
 * 语义相似不自动升级、观点变化前后原文+时间、跨 owner 隔离。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const { appendMessage, addIdeaCard } = await import('../lib/repo/conversation.ts');
const { createConfirmationEvent } = await import('../lib/repo/confirmation-events.ts');
const {
  suggestRelationFromInsight,
  confirmRelationSuggestion,
  rejectRelationSuggestion,
  listRelationViewsForProject,
} = await import('../lib/p15/relation-service.ts');
const { appendEvolution, listEvolution, seedEvolutionFromConflict } = await import('../lib/repo/thought-evolution.ts');
const { setInsightFeedback } = await import('../lib/repo/thought-reviews.ts');
const { usableAsEvidence, isRelationType } = await import('../lib/agent/relation-types.ts');
const { applyP13Migrations } = await import('../scripts/p13-migrate.mjs');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

/* ---------- 1. 纯函数：关系纪律 ---------- */
assert(isRelationType('supports') && isRelationType('related_to') && !isRelationType('random'), '七类枚举白名单');
ok('关系枚举白名单：仅七类');
assert(!usableAsEvidence({ relation: 'related_to', source: 'user', status: 'confirmed' }), 'related_to 不作论据');
assert(!usableAsEvidence({ relation: 'supports', source: 'ai', status: 'pending', confirmedRef: '' }), 'AI pending 不作论据');
assert(usableAsEvidence({ relation: 'supports', source: 'ai', status: 'confirmed', confirmedRef: 'evt-id' }), 'AI 确认后可作论据');
ok('关系可证据性：语义相关不算支持、AI 未确认不算事实');

/* ---------- 2. 真库 ---------- */
const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const other = crypto.randomUUID();
const project = crypto.randomUUID();

try {
  await client.connect();
  await applyP13Migrations(client);
  await client.query('insert into users (id, created_at) values ($1, now()), ($2, now())', [owner, other]);
  await client.query(
    `insert into projects (id, owner_id, title, premise, reader, promise, model_type, framework_name, framework_parts, boundary, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())`,
    [project, owner, 'P15.2 关系回归', '命题', '读者', '承诺', '方法', '恢复术', JSON.stringify(['分类']), '边界'],
  );

  const cardA = await addIdeaCard({ ownerId: owner, projectId: project, tag: 'claim', content: '协作的主要障碍是流程', source: 'user', status: 'confirmed' });
  const cardB = await addIdeaCard({ ownerId: owner, projectId: project, tag: 'claim', content: '协作方式需要调整', source: 'user', status: 'confirmed' });

  // 造一条 relation 洞察（直接插库，来源引用思想卡）。
  const insightId = crypto.randomUUID();
  const reviewId = crypto.randomUUID();
  await client.query('insert into thought_reviews (id, owner_id, period_key, version, config_version, status) values ($1,$2,$3,1,$4,$5)',
    [reviewId, owner, 'custom:p152', 'p15.1-rule-v1', 'done']);
  await client.query(
    `insert into thought_insights (id, owner_id, review_id, insight_type, title, summary, evidence_refs, dedupe_key)
     values ($1,$2,$3,'relation',$4,$5,$6,$7)`,
    [insightId, owner, reviewId, '可能相关：协作与流程',
      '两个主题共现，只是语义相关',
      JSON.stringify([{ type: 'idea_card', id: cardA.id }, { type: 'idea_card', id: cardB.id }]),
      'relation:test'],
  );

  // 建议关系：不指定类型 → related_to，AI 建议 pending。
  const s1 = await suggestRelationFromInsight({
    ownerId: owner, projectId: project, insightId, fromIdeaId: cardA.id, toIdeaId: cardB.id,
  });
  assert(s1.relation && s1.relation.relationType === 'related_to', '语义相关默认 related_to');
  assert(s1.relation.status === 'pending' && s1.relation.source === 'ai', 'AI 建议必须 pending');
  ok('AI 关系建议：默认 related_to、pending、不自动升级为支持');

  // 重复建议幂等。
  const s2 = await suggestRelationFromInsight({
    ownerId: owner, projectId: project, insightId, fromIdeaId: cardA.id, toIdeaId: cardB.id,
  });
  assert(s2.relation === null, '重复关系建议应幂等');
  ok('重复关系建议幂等：不重复建边');

  const relationId = s1.relation.id;
  // 用无效事件 id 确认应失败（凭据必须是真实事件）。
  let invalidRejected = false;
  try {
    await confirmRelationSuggestion(owner, relationId, crypto.randomUUID());
  } catch { invalidRejected = true; }
  assert(invalidRejected, '伪造事件 id 不得确认关系');
  ok('确认凭据：伪造事件 id 被拒绝');

  // 造真实作者消息 → 确认事件 → 用事件 id 确认。
  const msg = await appendMessage({ ownerId: owner, projectId: project, role: 'user', source: 'user', content: '我确认这两张卡确实相关' });
  const event = await createConfirmationEvent({ ownerId: owner, projectId: project, eventType: 'message', sourceRef: msg.id, actor: '作者本人' });
  const confirmed = await confirmRelationSuggestion(owner, relationId, event.id);
  assert(confirmed?.status === 'confirmed' && confirmed.confirmedRef === event.id, '真实事件确认后状态变 confirmed');
  ok('作者真实事件凭据确认：pending → confirmed，凭据指向真实事件');

  // 排除建议需要原因（另造一条不同方向的关系）。
  const s3 = await suggestRelationFromInsight({
    ownerId: owner, projectId: project, insightId, fromIdeaId: cardB.id, toIdeaId: cardA.id, relationType: 'supports',
  });
  assert(s3.relation && s3.relation.relationType === 'supports', '作者可显式指定强关系');
  const relationId3 = s3.relation.id;
  let noReasonRejected = false;
  try { await rejectRelationSuggestion(owner, relationId3, '  '); } catch { noReasonRejected = true; }
  assert(noReasonRejected, '排除必须有原因');
  const rejected = await rejectRelationSuggestion(owner, relationId3, '没有依据说支持');
  assert(rejected?.status === 'excluded', '排除后状态 excluded');
  ok('作者排除关系建议：必须给原因、状态 excluded');

  // 关系视图 owner 隔离。
  const views = await listRelationViewsForProject(owner, project);
  assert(views.length >= 2, '关系视图应含已确认与已排除');
  ok(`关系视图复用 P10：${views.length} 条，含确认态与排除态`);

  // 观点演变：追加阶段，前后原文 + 时间。
  const ev1 = await appendEvolution({
    ownerId: owner, ideaCardId: cardA.id, phase: 'earliest', beforeText: '', afterText: '最初认为协作障碍是人手不够',
    sourceRefs: [{ type: 'idea_card', id: cardA.id }],
  });
  const ev2 = await appendEvolution({
    ownerId: owner, ideaCardId: cardA.id, phase: 'correction', beforeText: '最初认为是人手不够', afterText: '现在认为障碍是流程没有改变',
    sourceRefs: [{ type: 'idea_card', id: cardA.id }],
  });
  assert(ev1 && ev2, '演变阶段应落库');
  const timeline = await listEvolution(owner, cardA.id);
  assert(timeline.timeline.length === 2, '时间线应有两个阶段');
  assert(timeline.timeline[0].at <= timeline.timeline[1].at, '时间线按时间升序');
  const last = timeline.timeline[timeline.timeline.length - 1];
  assert(last.beforeText.includes('人手') && last.afterText.includes('流程'), '演变保留前后原文');
  assert(timeline.card?.content === '协作的主要障碍是流程', '旧思想卡内容不被覆盖');
  ok('观点演变：时间升序、前后原文并列、旧观点不覆盖');

  // 跨 owner 隔离：other 读不到 owner 的演变与思想卡。
  const cross = await listEvolution(other, cardA.id);
  assert(cross.card === null && cross.timeline.length === 0, '跨 owner 不得读演变');
  const crossEvo = await appendEvolution({ ownerId: other, ideaCardId: cardA.id, phase: 'current', beforeText: '', afterText: '篡改' });
  assert(crossEvo === null, '跨 owner 不得写演变');
  ok('跨 owner 隔离：演变的读写均拒绝');

  // 作者反馈状态不影响关系真实性：纠正洞察不删关系。
  await setInsightFeedback({ ownerId: owner, insightId, verdict: 'corrected', note: '其实只是相关' });
  const viewsAfter = await listRelationViewsForProject(owner, project);
  assert(viewsAfter.length >= 1, '纠正洞察不删除已确认关系');
  ok('洞察纠正不连带删除关系与原始记录');

} finally {
  await client.query('delete from thought_evolution_events where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from idea_relations where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from confirmation_events where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from thought_insights where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from thought_reviews where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from messages where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from idea_cards where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from projects where id=$1', [project]).catch(() => {});
  await client.query('delete from users where id in ($1,$2)', [owner, other]).catch(() => {});
  await client.end();
}

console.log(`\n[P15.2] ${passed} PASS / ${failed} FAIL`);
process.exit(failed ? 1 : 0);
