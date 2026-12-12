/**
 * P12.4 选题→写作任务回归：一题多作、复用 P11 Profile、来源快照冻结、归属隔离、删除安全。
 */
import { register } from 'node:module';
register('./ts-test-loader.mjs', import.meta.url);

const convert = await import('../lib/p12/topic-to-task.ts');
let passed = 0; let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) { if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); } }

const topic = {
  id: 't-1', ownerId: 'o-1', rawInput: '原始想法原文', title: '标题', summary: '',
  coreQuestion: '核心问题？', coreAngle: '我的角度', intendedAudience: '中小企业老板',
  valueProposition: '', status: 'selected', primaryPurpose: null,
  suggestedContentForms: [], suggestedChannels: [], sourceType: 'manual_capture',
  sourceRefs: [], evidenceGaps: ['缺案例'], ownerConfirmedFields: ['coreQuestion', 'intendedAudience'],
  dedupeHash: '', archivedAt: null, createdAt: new Date(), updatedAt: new Date(),
};
const snapshot = convert.buildTopicSourceSnapshot(topic);
assert(snapshot.fieldStatus.coreQuestion === 'owner-confirmed', '作者确认字段标 confirmed');
assert(snapshot.fieldStatus.coreAngle === 'unconfirmed', '未确认字段不冒充作者确认');
assert(snapshot.rawInput === '原始想法原文', '原文冻结进快照');
ok('来源快照：字段级确认态，原文冻结，不伪造');

const profile = convert.buildProfileFromTopic(topic, {
  projectId: 'p-1', title: '任务', contentForm: 'long_form', primaryPurpose: 'share', channelFamily: 'general',
});
assert(profile.audience.description === '中小企业老板', '已确认受众进入 Profile');
const unconfirmedAudience = convert.buildProfileFromTopic({ ...topic, ownerConfirmedFields: [] }, {
  projectId: 'p-1', title: '任务', contentForm: 'long_form', primaryPurpose: 'share', channelFamily: 'general',
});
assert(unconfirmedAudience.audience.description.includes('尚未经作者确认'), '未确认受众不写成作者事实');
assert(profile.primaryPurpose === 'share', '默认目的合法');
ok('Profile 复用：确认字段带入、未确认明确标注、P11 默认兜底');

const preview = convert.previewTopicSync(topic, { ...snapshot, coreAngle: '旧角度' });
assert(preview.some((p) => p.field === 'coreAngle' && p.confirmed === false), '同步预览显示未确认变更');
assert(!convert.previewTopicSync(topic, snapshot).length, '无变化时预览为空');
ok('同步预览：只列变化字段且不自动写入');

// ---- 真库：一题多作 + 快照 + 删除安全 ----
const pg = (await import('pg')).default;
const url = process.env.DATABASE_URL;
assert(!!url, '需要 DATABASE_URL');
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const { applyP12Migrations } = await import('./p12-migrate.mjs');
  await applyP12Migrations(client);
  const owner = '88888888-8888-4888-8888-888888888888';
  const other = '99999999-9999-4999-8999-999999999999';
  await client.query('DELETE FROM topic_task_links WHERE owner_id IN ($1,$2)', [owner, other]);
  await client.query('DELETE FROM writing_outputs WHERE owner_id IN ($1,$2)', [owner, other]);
  await client.query('DELETE FROM topics WHERE owner_id IN ($1,$2)', [owner, other]);

  const { rows: [row] } = await client.query(
    `INSERT INTO topics (owner_id,raw_input,title,status) VALUES ($1,'原文','一题多作','selected') RETURNING id`, [owner],
  );
  const projectIds = [];
  for (let i = 0; i < 2; i += 1) {
    const { rows: [p] } = await client.query(
      `INSERT INTO projects (owner_id,title,premise,reader,promise,model_type,framework_name,framework_parts,boundary)
       VALUES ($1,$2,'','','','','','[]'::jsonb,'') RETURNING id`, [owner, `项目${i}`],
    );
    projectIds.push(p.id);
  }
  const outputs = [];
  for (const [i, projectId] of projectIds.entries()) {
    const { rows: [out] } = await client.query(
      `INSERT INTO writing_outputs (owner_id,project_id,title,content_form,primary_purpose,channel_family,audience,task_constraints,primary_topic_id)
       VALUES ($1,$2,$3,$4,'share','general','{"description":"读者"}'::jsonb,'{}'::jsonb,$5) RETURNING id`,
      [owner, projectId, `任务${i}`, i === 0 ? 'long_form' : 'spoken_script', row.id],
    );
    outputs.push(out.id);
    await client.query(
      `INSERT INTO topic_task_links (owner_id,topic_id,output_id,is_primary,source_snapshot)
       VALUES ($1,$2,$3,$4,$5::jsonb)`,
      [owner, row.id, out.id, i === 0, JSON.stringify(snapshot)],
    );
  }
  const { rows: links } = await client.query('SELECT output_id, is_primary FROM topic_task_links WHERE topic_id=$1', [row.id]);
  assert(links.length === 2, '一个选题派生两个任务可并存（0022 修正后）');
  const { rows: primaryPerOutput } = await client.query(
    'SELECT output_id, count(*)::int AS n FROM topic_task_links WHERE is_primary GROUP BY output_id',
  );
  assert(primaryPerOutput.every((r) => r.n === 1), '每个写作任务只有一个主选题');
  const { rows: foreignSight } = await client.query(
    'SELECT id FROM topic_task_links WHERE topic_id=$1 AND owner_id=$2', [row.id, other],
  );
  assert(foreignSight.length === 0, '跨 owner 看不到关联');

  // 删除一个任务不删除选题，也不删除另一个任务
  await client.query('DELETE FROM topic_task_links WHERE output_id=$1 AND owner_id=$2', [outputs[0], owner]);
  await client.query('DELETE FROM writing_outputs WHERE id=$1 AND owner_id=$2', [outputs[0], owner]);
  const { rows: [topicAfter] } = await client.query('SELECT id FROM topics WHERE id=$1', [row.id]);
  assert(!!topicAfter, '删除任务不删除选题');
  const { rows: remaining } = await client.query('SELECT output_id FROM topic_task_links WHERE topic_id=$1', [row.id]);
  assert(remaining.length === 1, '删除一个任务不影响另一个任务');

  await client.query('DELETE FROM topic_task_links WHERE owner_id IN ($1,$2)', [owner, other]);
  for (const p of projectIds) await client.query('DELETE FROM projects WHERE id=$1', [p]);
  await client.query('DELETE FROM writing_outputs WHERE owner_id IN ($1,$2)', [owner, other]);
  await client.query('DELETE FROM topics WHERE owner_id IN ($1,$2)', [owner, other]);
  ok('真库：一题多作、单主任务、owner 隔离、删除任务不删选题');
} finally {
  await client.end();
}

console.log(`\nP12.4 选题派生回归：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
