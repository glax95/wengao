/**
 * P10.1 思想对象关系网络 + DEBT-021 资产包修复回归（纯函数 + 真库，不调模型）。
 * 覆盖：七类关系、AI 建议未确认不当事实、owner 隔离、删除清边、资产包思想卡与关系往返。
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
const { isRelationType, usableAsEvidence } = await import('../lib/agent/relation-types.ts');
const {
  addIdeaRelation, confirmIdeaRelation, rejectIdeaRelation,
  listIdeaRelations, queryIdeaNetwork, deleteIdeaRelationsFor,
} = await import('../lib/repo/idea-relations.ts');
const { exportAssetPackage, importAssetPackage } = await import('../lib/asset-package/service.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

// 纯函数：related_to 不升级为证据；AI 建议未确认不可用
assert(isRelationType('supports') && isRelationType('sourced_from') && !isRelationType('proves'), '七类关系枚举正确');
assert(!usableAsEvidence({ relation: 'related_to', source: 'user', status: 'confirmed' }), '相关永不当作支持/证明');
assert(!usableAsEvidence({ relation: 'supports', source: 'ai', status: 'pending' }), 'AI 建议未确认不当事实');
assert(!usableAsEvidence({ relation: 'supports', source: 'ai', status: 'confirmed' }), 'AI 建议确认缺凭据仍不可用');
assert(usableAsEvidence({ relation: 'supports', source: 'ai', status: 'confirmed', confirmedRef: 'm1' }), '作者确认后 AI 建议可作论据');
assert(usableAsEvidence({ relation: 'refutes', source: 'user', status: 'confirmed' }), '作者建立的关系可用');
ok('关系纪律：related_to 不升级 / AI 建议须确认且有凭据');

const client = new pg.Client({ connectionString: dbUrl });
await client.connect();
await applyP10Migrations(client);
const owner = crypto.randomUUID();
const attacker = crypto.randomUUID();
const project = crypto.randomUUID();
let importedProject = '';

try {
  await client.query('insert into users (id) values ($1),($2)', [owner, attacker]);
  await client.query('insert into projects (id, owner_id, title) values ($1,$2,$3)', [project, owner, 'P10关系测试']);
  const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  for (let i = 0; i < ids.length; i += 1) {
    await client.query(
      `insert into idea_cards (id, project_id, owner_id, tag, content, source, source_ref, supports, counter, object_type, status, confirmed_ref)
       values ($1,$2,$3,'claim',$4,'user',$5,'主张','反例',$6,'confirmed','作者确认')`,
      [ids[i], project, owner, `观点${i + 1}`, `源-${i}`, i === 0 ? 'claim' : 'evidence'],
    );
  }

  const support = await addIdeaRelation({
    ownerId: owner, projectId: project, fromIdeaId: ids[0], toIdeaId: ids[1],
    relationType: 'supports', source: 'user',
  });
  assert(support?.status === 'confirmed' && support.source === 'user', '作者建立的关系直接 confirmed');
  const aiRefute = await addIdeaRelation({
    ownerId: owner, projectId: project, fromIdeaId: ids[0], toIdeaId: ids[2],
    relationType: 'refutes', source: 'ai', reason: '这里有反方',
  });
  assert(aiRefute?.status === 'pending', 'AI 建议默认 pending，不冒充事实');
  assert(await addIdeaRelation({
    ownerId: owner, projectId: project, fromIdeaId: ids[0], toIdeaId: ids[1],
    relationType: 'supports', source: 'user',
  }) === null, '重复边幂等，不产生第二条');
  ok('关系写入：作者确认 / AI 建议 pending / 重复边幂等');

  const network = await queryIdeaNetwork(owner, ids[0], { projectId: project });
  assert(network.length === 2 && network.some((r) => r.relatedContent === '观点2'), '可查某观点的支持与反驳，并带另一端原文');
  assert((await listIdeaRelations(owner, { relationType: 'supports' })).length === 1, '按关系类型筛选');
  assert((await listIdeaRelations(owner, { status: 'pending' })).length === 1, '按状态筛选');
  ok('关系查询：按端点/类型/状态，带原文');

  const confirmed = await confirmIdeaRelation(owner, aiRefute.id, '作者确认消息');
  assert(confirmed?.status === 'confirmed' && confirmed.confirmedRef === '作者确认消息', '作者确认 AI 建议写凭据');
  assert(usableAsEvidence({
    relation: confirmed.relationType, source: confirmed.source,
    status: confirmed.status, confirmedRef: confirmed.confirmedRef,
  }), '确认后的 AI 建议可作论据');
  const rejected = await addIdeaRelation({
    ownerId: owner, projectId: project, fromIdeaId: ids[1], toIdeaId: ids[2],
    relationType: 'related_to', source: 'ai',
  });
  assert((await rejectIdeaRelation(owner, rejected.id, '只是相关'))?.status === 'excluded', '排除关系须给原因并落 excluded');
  let noReason = false;
  try { await rejectIdeaRelation(owner, rejected.id, ''); } catch { noReason = true; }
  assert(noReason, '空原因排除被拒');
  ok('作者处置：确认带凭据 / 排除带原因 / 不可重复改');

  let cross = false;
  try { await addIdeaRelation({
    ownerId: attacker, projectId: project, fromIdeaId: ids[0], toIdeaId: ids[1], relationType: 'supports', source: 'user',
  }); } catch { cross = true; }
  assert(cross, '跨 owner 建关系被拒');
  let leak = false;
  try { await queryIdeaNetwork(attacker, ids[0]); } catch { leak = true; }
  assert(leak, '跨 owner 查关系网络被拒');
  ok('owner 隔离：跨用户读写均被拒');

  // DEBT-021：导出→导入，思想卡与关系完整往返
  const archive = await exportAssetPackage(owner, project);
  assert(archive && archive.length > 0, '资产包导出成功');
  const imported = await importAssetPackage(archive, owner);
  assert(imported.ok && imported.counts.idea_cards === 3, '思想卡实际导入（DEBT-021 修复）');
  assert(imported.counts.idea_relations === 3, '关系随包导入');
  importedProject = imported.projectId;
  const cards = await client.query(
    `select content, source_ref, supports, counter, object_type, status, confirmed_ref from idea_cards where project_id=$1 order by content`,
    [importedProject],
  );
  assert(cards.rows.length === 3 && cards.rows.every((r) => r.source_ref.startsWith('源-')), 'sourceRef 保留');
  assert(cards.rows.some((r) => r.status === 'confirmed' && r.confirmed_ref === '作者确认'), '确认态与确认凭据保留');
  assert(cards.rows.some((r) => r.object_type === 'evidence' && r.counter === '反例'), 'objectType 与 counter 保留');
  assert((await client.query('select count(*)::int as n from idea_relations where project_id=$1', [importedProject])).rows[0].n === 3, '导入关系端点重映射后仍完整');
  ok('资产包往返：思想卡确认态/出处/类别/反证 + 关系完整（DEBT-021 清偿）');

  // 删除思想对象清边
  const before = (await client.query('select count(*)::int as n from idea_relations where owner_id=$1 and project_id=$2', [owner, project])).rows[0].n;
  const removed = await deleteIdeaRelationsFor(owner, ids);
  const after = (await client.query('select count(*)::int as n from idea_relations where owner_id=$1 and project_id=$2', [owner, project])).rows[0].n;
  assert(removed === before && after === 0, '删除思想对象后关联边全部清理，无孤儿');
  ok('删除清边：无悬空关系');

  console.log('ALL PASS: P10.1 思想关系网络与资产包修复回归通过');
} finally {
  await client.query('delete from idea_relations where project_id=$1 or owner_id=$2 or owner_id=$3', [importedProject, owner, attacker]);
  await client.query('delete from idea_cards where project_id=$1 or owner_id=$2', [importedProject, owner]);
  await client.query('delete from projects where owner_id=$1', [owner]);
  for (const o of [owner, attacker]) await client.query('delete from users where id=$1', [o]);
  await client.end();
}
