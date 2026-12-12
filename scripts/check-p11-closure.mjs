/**
 * P11.4a 思想关系产品闭环回归（真库，自清理，不调模型）。
 * 覆盖：确认事件真伪/归属/删除、端点与双向定位、证据纪律、并发确认、
 *      跨项目清边、项目删除端点/事件审计、API/UI/迁移契约静态检查。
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
const { applyP11Migrations } = await import('./p11-migrate.mjs');
const { usableAsEvidence } = await import('../lib/agent/relation-types.ts');
const { formatRelationContext } = await import('../lib/agent/relation-context.ts');
const {
  createConfirmationEvent, verifyConfirmationEvent,
} = await import('../lib/repo/confirmation-events.ts');
const {
  addIdeaRelation, confirmIdeaRelationWithEvent, listRelationViews, deleteIdeaRelationsFor,
} = await import('../lib/repo/idea-relations.ts');
const { deleteProjectCascade } = await import('../lib/repo/project-lifecycle.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}
const read = (file) => readFileSync(path.resolve(process.cwd(), file), 'utf8');

// 静态契约：迁移、schema、API、UI 与 P11 迁移版本一次对齐。
{
  const migration = read('db/migrations/0016_p11_knowledge_closure.sql');
  const schemaSql = read('db/schema.sql');
  const schemaTs = read('lib/db/schema.ts');
  const migrate = read('scripts/p11-migrate.mjs');
  const route = read('app/api/idea-relations/route.ts');
  const panel = read('components/features/IdeaRelationsPanel.tsx');
  assert(migration.includes('relation_endpoints') && migration.includes('confirmation_events'), '0016 建齐端点与确认事件表');
  assert(migration.includes('relation_semantic') && migration.includes('asset_extraction_suggestions ADD COLUMN IF NOT EXISTS generation_snapshot_id'), '0016 一次建齐后续阶段列');
  assert(migration.includes('style_preferences_owner_dimension_scope_v2_unique') && migration.includes('DROP INDEX IF EXISTS style_preferences_owner_dimension_scope_unique'), '偏好唯一索引按七维 COALESCE 替换');
  assert(migrate.includes("'0016_p11_knowledge_closure'") && migrate.includes("'0015_p11_rules_tools'"), 'P11 迁移版本保留 0015 并纳入 0016');
  assert(schemaSql.includes('confirmation_events') && schemaTs.includes('export const confirmationEvents') && schemaTs.includes('relationSemantic'), 'db/schema.sql 与 schema.ts 同步');
  assert(route.includes('requireOwnerId') && route.includes('assertOwnsProject') && route.includes("default('ai')") && route.includes('confirmIdeaRelationWithEvent'), 'API 全入口鉴权且 AI 默认 pending');
  assert(panel.includes('IdeaRelationsPanel') && panel.includes('/api/idea-relations') && panel.includes('sourced_from'), '知识页关系面板已接入并支持来源关系');
  // P11.4b：反向沉淀 / 作者偏好 / 跨项目个人知识进入写作上下文的产品面契约。
  const extractionRoute = read('app/api/extraction/route.ts');
  const preferenceRoute = read('app/api/style-preferences/route.ts');
  const extractionPanel = read('components/features/ExtractionPanel.tsx');
  const preferencePanel = read('components/features/StylePreferencesPanel.tsx');
  const extractSrc = read('lib/knowledge/extract.ts');
  for (const col of ['source_version_id', 'content_hash', 'dedupe_hash', 'generation_source', 'generation_snapshot_id']) {
    assert(migration.includes(col), `0016 已含沉淀定位列 ${col}`);
  }
  for (const col of ['scope_form', 'scope_purpose', 'scope_channel_family', 'scope_output_id', 'verified_at']) {
    assert(migration.includes(col), `0016 已含偏好作用域列 ${col}`);
  }
  assert(extractSrc.includes('sha256Hex') && !/input\.body\.indexOf\(quote\)/.test(extractSrc), '沉淀候选按真实位置定位并用 SHA-256 查重');
  assert(extractionRoute.includes('requireOwnerId') && extractionRoute.includes('assertOwnsProject') && extractionRoute.includes('suggestWithAi'), '沉淀 API 鉴权且 AI 建议走独立通道');
  assert(preferenceRoute.includes('requireOwnerId') && preferenceRoute.includes('archiveStylePreference'), '偏好 API 鉴权且支持归档');
  assert(extractionPanel.includes('/api/extraction') && preferencePanel.includes('/api/style-preferences'), '沉淀与偏好面板均已接入 API');
  ok('静态契约：0016 / schema / API / UI 齐备');
}

// 证据纪律：只有 supports/refutes 且确认才作论据。
assert(!usableAsEvidence({ relation: 'derives_from', source: 'user', status: 'confirmed' }), '推导自不自动升级为论证证据');
assert(!usableAsEvidence({ relation: 'sourced_from', source: 'user', status: 'confirmed' }), '来源关系不自动升级为论证证据');
assert(!usableAsEvidence({ relation: 'supports', source: 'ai', status: 'confirmed' }), 'AI 确认缺凭据不可用');
assert(usableAsEvidence({ relation: 'refutes', source: 'user', status: 'confirmed' }), '作者确认的反驳可用');
ok('证据纪律：supports/refutes 之外不自动升级');

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const attacker = crypto.randomUUID();
const projectA = crypto.randomUUID();
const projectB = crypto.randomUUID();
const cardA = crypto.randomUUID();
const cardA2 = crypto.randomUUID();
const cardB = crypto.randomUUID();
const cardC = crypto.randomUUID();
const message = crypto.randomUUID();
const message2 = crypto.randomUUID();
const source = crypto.randomUUID();
await client.connect();

try {
  await applyP11Migrations(client);
  await client.query('insert into users (id) values ($1),($2)', [owner, attacker]);
  await client.query('insert into projects (id, owner_id, title) values ($1,$2,$3),($4,$2,$5)',
    [projectA, owner, '关系项目A', projectB, '关系项目B']);
  for (const [id, pid] of [[cardA, projectA], [cardA2, projectA], [cardB, projectB], [cardC, projectA]]) {
    await client.query(
      `insert into idea_cards (id, project_id, owner_id, tag, content, source, status, object_type)
       values ($1,$2,$3,'claim',$4,'user','confirmed','claim')`,
      [id, pid, owner, `观点-${id.slice(0, 6)}`],
    );
  }
  for (const [id, content] of [[message, '这是我确认关系的原话'], [message2, '第二条原话']]) {
    await client.query(
      `insert into messages (id, project_id, owner_id, role, source, content) values ($1,$2,$3,'user','user',$4)`,
      [id, projectA, owner, content],
    );
  }
  await client.query('insert into knowledge_sources (id, owner_id, project_id, name, kind, content) values ($1,$2,$3,$4,$5,$6)',
    [source, owner, projectA, '外部资料', 'paste', '来源正文']);

  const event = await createConfirmationEvent({
    ownerId: owner, projectId: projectA, eventType: 'message', sourceRef: message, actor: owner,
  });
  assert(event.id && event.payloadHash, '作者消息可登记为确认事件');
  let crossOwnerEvent = false;
  try {
    await createConfirmationEvent({ ownerId: attacker, projectId: projectA, eventType: 'message', sourceRef: message, actor: attacker });
  } catch { crossOwnerEvent = true; }
  assert(crossOwnerEvent, '他人不能拿我的消息登记事件');
  let crossProjectEvent = false;
  try {
    await createConfirmationEvent({ ownerId: owner, projectId: projectB, eventType: 'message', sourceRef: message, actor: owner });
  } catch { crossProjectEvent = true; }
  assert(crossProjectEvent, '消息与事件项目不一致被拒');
  assert((await verifyConfirmationEvent(owner, projectB, event.id)) === null, '跨项目使用事件被拒');
  assert((await verifyConfirmationEvent(owner, projectA, crypto.randomUUID())) === null, '伪造事件 id 被拒');
  const deletedMessage = crypto.randomUUID();
  await client.query('insert into messages (id, project_id, owner_id, role, source, content) values ($1,$2,$3,$4,$5,$6)',
    [deletedMessage, projectA, owner, 'user', 'user', '临时原话']);
  const staleEvent = await createConfirmationEvent({
    ownerId: owner, projectId: projectA, eventType: 'message', sourceRef: deletedMessage, actor: owner,
  });
  await client.query('delete from messages where id=$1', [deletedMessage]);
  assert((await verifyConfirmationEvent(owner, projectA, staleEvent.id)) === null, '已删除消息不能作确认凭据');
  ok('确认事件：真实来源 / owner-project 隔离 / 伪造与删除失效');

  const relation = await addIdeaRelation({
    ownerId: owner, projectId: projectA, fromIdeaId: cardA, toIdeaId: cardA2,
    relationType: 'sourced_from', relationSemantic: 'source', source: 'ai',
    reason: '来自外部资料',
    fromEndpoint: { targetKind: 'idea_card', targetId: cardA },
    toEndpoint: {
      targetKind: 'knowledge_source', targetId: source, sourceRef: '外部资料#1',
      offset: 12, length: 5, snapshotText: '来源摘要：外部资料',
    },
  });
  assert(relation && relation.status === 'pending' && relation.relationSemantic === 'source', 'AI 来源建议默认 pending 且语义落 source');
  const endpointRows = await client.query('select side, target_kind, target_id, "offset" from relation_endpoints where relation_id=$1 order by side', [relation.id]);
  assert(endpointRows.rows.length === 2, '两端端点都必须落库');
  const toEndpoint = endpointRows.rows.find((r) => r.side === 'to');
  assert(toEndpoint?.target_kind === 'knowledge_source' && toEndpoint.target_id === source && toEndpoint.offset === 12, 'sourced_from 终点可为知识源并保留定位');
  assert(relation.originProjectId === projectA && relation.toEndpointId, '关系回写端点与来源项目');
  const views = await listRelationViews(owner, { projectId: projectA });
  const context = formatRelationContext(views);
  assert(context.includes('来源摘要') && context.includes(source.slice(0, 8)) && context.includes('依据=') && context.includes('来源='), 'Agent 上下文含两端摘要、类型、状态、凭据与来源');
  assert(!context.includes('可直接作论证证据'), 'sourced_from 不标为论证证据');
  ok('端点与上下文：两端定位可查，来源关系不升级');

  let forgedConfirm = false;
  try { await confirmIdeaRelationWithEvent(owner, relation.id, crypto.randomUUID()); } catch { forgedConfirm = true; }
  assert(forgedConfirm, '伪造事件不能确认关系');
  const confirmed = await confirmIdeaRelationWithEvent(owner, relation.id, event.id);
  assert(confirmed?.status === 'confirmed' && confirmed.confirmedRef === event.id, '作者事件可确认 AI 建议并写事件 id');
  assert((await confirmIdeaRelationWithEvent(owner, relation.id, event.id)) === null, '重复/并发确认只成功一次');
  assert((await confirmIdeaRelationWithEvent(attacker, relation.id, event.id)) === null, '他人不能确认我的关系');
  ok('确认闭环：事件凭据 / 幂等 / 越权拒绝');

  // 跨项目边：关系本体在 B，端点指向 A 的思想卡，删卡时按端点双向清理。
  const cross = await addIdeaRelation({
    ownerId: owner, projectId: projectB, fromIdeaId: cardB, toIdeaId: cardA2,
    relationType: 'related_to', relationSemantic: 'structure', source: 'user',
  });
  assert(cross && cross.projectId === projectB, '可建立同作者跨项目关系');
  const removed = await deleteIdeaRelationsFor(owner, [cardA2]);
  assert(removed >= 2, '删思想卡按端点清掉本项目和跨项目所有相关边');
  const relationLeft = await client.query('select count(*)::int as n from idea_relations where id in ($1,$2)', [relation.id, cross.id]);
  const endpointLeft = await client.query('select count(*)::int as n from relation_endpoints where relation_id in ($1,$2)', [relation.id, cross.id]);
  assert(relationLeft.rows[0].n === 0 && endpointLeft.rows[0].n === 0, '删卡后关系与端点均无悬空残留');
  ok('删除清边：跨项目关系按端点双向清理');

  // 项目删除：清项目作用域端点/事件，作者级事件只清 source_ref 保留最小审计。
  const event2 = await createConfirmationEvent({
    ownerId: owner, projectId: projectA, eventType: 'message', sourceRef: message2, actor: owner,
  });
  const ownerEvent = await createConfirmationEvent({
    ownerId: owner, projectId: null, eventType: 'message', sourceRef: message2, actor: owner,
  });
  const keep = await addIdeaRelation({
    ownerId: owner, projectId: projectA, fromIdeaId: cardA, toIdeaId: cardC,
    relationType: 'supports', relationSemantic: 'argument', source: 'ai',
  });
  await confirmIdeaRelationWithEvent(owner, keep.id, event2.id);
  const deletedProject = await deleteProjectCascade(owner, projectA);
  assert(deletedProject.ok === true, '项目删除成功');
  const projectEventLeft = await client.query('select count(*)::int as n from confirmation_events where owner_id=$1 and project_id=$2', [owner, projectA]);
  const projectEndpointLeft = await client.query('select count(*)::int as n from relation_endpoints where owner_id=$1 and (project_id=$2 or target_project_id=$2)', [owner, projectA]);
  const retained = await client.query('select source_ref from confirmation_events where id=$1', [ownerEvent.id]);
  assert(projectEventLeft.rows[0].n === 0 && projectEndpointLeft.rows[0].n === 0, '项目删除清掉作用域端点与确认事件');
  assert(retained.rows.length === 1 && retained.rows[0].source_ref === '', '作者级事件保留最小审计并清除悬空来源');
  assert((await client.query('select count(*)::int as n from projects where id=$1', [projectB])).rows[0].n === 1, '其他项目不受影响');
  ok('项目删除：端点/事件作用域归零，作者级审计保留');

  console.log('ALL PASS: P11.4a 思想关系产品闭环回归通过');
} finally {
  for (const o of [owner, attacker]) {
    await client.query('delete from confirmation_events where owner_id=$1', [o]);
    await client.query('delete from relation_endpoints where owner_id=$1', [o]);
    await client.query('delete from idea_relations where owner_id=$1', [o]);
    await client.query('delete from project_deletion_events where owner_id=$1', [o]);
    await client.query('delete from messages where owner_id=$1', [o]);
    await client.query('delete from idea_cards where owner_id=$1', [o]);
    await client.query('delete from knowledge_sources where owner_id=$1', [o]);
    await client.query('delete from projects where owner_id=$1', [o]);
    await client.query('delete from users where id=$1', [o]);
  }
  await client.end();
}
