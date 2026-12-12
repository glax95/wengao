/**
 * P11.1 输出物导出/导入边界 + P11.6 项目资产包 v2 回归（真库，自清理，不调模型）。
 * 前半段守住输出物 JSON/Markdown 契约；后半段验证 v2 往返、v1 兼容、导入报告与回滚。
 */
import { createHash } from 'node:crypto';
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
const {
  createWritingOutput, buildOutputExport, outputExportToMarkdown, importWritingOutput,
} = await import('../lib/repo/writing-outputs.ts');
const { addOutputBlock, listOutputBlocks } = await import('../lib/repo/output-blocks.ts');
const { createChannelProfile, listChannelProfiles } = await import('../lib/repo/channel-profiles.ts');
const {
  ASSET_FORMAT, ASSET_VERSION, exportAssetPackage, preflightAssetPackage, importAssetPackage,
  EXPORT_ONLY_SECTIONS,
} = await import('../lib/asset-package/service.ts');
const { encodeZip, decodeZip } = await import('../lib/asset-package/zip.ts');
const { summarizeImportReport } = await import('../lib/asset-package/import-report.ts');
const { ensureEvaluationRubrics } = await import('../lib/repo/evaluation.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}
async function count(client, table, ownerId) {
  const sql = table === 'chapters'
    ? `select count(*)::int as n from chapters c join projects p on p.id=c.project_id where p.owner_id=$1`
    : `select count(*)::int as n from ${table} where owner_id=$1`;
  const r = await client.query(sql, [ownerId]);
  return r.rows[0].n;
}

const serviceText = readFileSync(path.resolve(process.cwd(), 'lib/asset-package/service.ts'), 'utf8');
assert(ASSET_FORMAT === 'wengao-asset-v1', '格式名仍是 wengao-asset-v1（识别旧包）');
assert(ASSET_VERSION === 3 && serviceText.includes('export const ASSET_VERSION = 3;'), '资产包版本升到 v3');
for (const section of [
  'writing_outputs', 'output_blocks', 'writing_task_profiles', 'resolved_profile_snapshots',
  'rule_applicabilities', 'tool_definitions', 'tool_selections', 'workflow_definitions',
  'relation_endpoints', 'asset_extraction_suggestions', 'evaluation_results', 'blind_reviews',
  'topics', 'topic_task_links', 'topic_analysis_runs',
]) {
  assert(serviceText.includes(`name: '${section}'`), `资产包含新节 ${section}`);
}
assert(Object.keys(EXPORT_ONLY_SECTIONS).length >= 12 && serviceText.includes('拒绝静默丢字段'), '只导出留档的节登记 + 高版本明确拒绝');
for (const section of ['topics', 'topic_task_links', 'topic_analysis_runs']) {
  assert(Object.keys(EXPORT_ONLY_SECTIONS).includes(section), `选题节 ${section} 仅留档不重建`);
}
assert(readFileSync(path.resolve(process.cwd(), 'lib/asset-package/import-report.ts'), 'utf8').includes('externalEndpoints'), '导入报告含跨项目外部端点分类');
ok('边界：ASSET_VERSION=3，15 个新节与导入报告齐备');

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const attacker = crypto.randomUUID();
const projectA = crypto.randomUUID();
const projectB = crypto.randomUUID();
const createdProjects = [];

await client.connect();
try {
  await applyP11Migrations(client);
  await client.query('insert into users (id) values ($1),($2)', [owner, attacker]);
  await client.query('insert into projects (id, owner_id, title) values ($1,$2,$3),($4,$2,$5)', [projectA, owner, '来源项目', projectB, '导入项目']);
  const before = {
    chapters: await count(client, 'chapters', owner),
    works: await count(client, 'works', owner),
    ideaCards: await count(client, 'idea_cards', owner),
    knowledge: await count(client, 'knowledge_sources', owner),
  };

  const created = await createWritingOutput(owner, {
    projectId: projectA,
    title: '可迁移输出',
    profile: {
      contentForm: 'long_form',
      primaryPurpose: 'explain',
      channelFamily: 'article_platform',
      audience: { description: '新读者' },
      constraints: {},
    },
  });
  await addOutputBlock(owner, { outputId: created.output.id, blockType: 'section', content: '## 唯一正文\n导出原文' });
  const payload = await buildOutputExport(owner, created.output.id);
  assert(payload.format === 'wengao-writing-output-v1' && payload.blocks.length === 1, '导出包含输出与块');
  assert(JSON.stringify(Object.keys(payload)) === JSON.stringify(['format', 'exportedAt', 'output', 'profile', 'blocks']), '导出顶层字段只有输出物契约');
  assert(!/credential|apiKey|SESSION_SECRET|APP_ENCRYPTION_KEY|BACKUP_ENCRYPTION_KEY/.test(JSON.stringify(payload)), '导出无凭证字段');
  assert(outputExportToMarkdown(payload).includes('导出原文'), 'Markdown 导出逐字保留正文');
  ok('导出：仅输出 JSON/Markdown，无密钥与资产包字段');

  const toImport = { ...payload, output: { ...payload.output, projectId: projectB } };
  const imported = await importWritingOutput(owner, toImport);
  assert(imported.output.id !== created.output.id && imported.output.projectId === projectB, '导入到另一项目生成新输出');
  assert((await listOutputBlocks(owner, imported.output.id)).length === 1, '导入保留块内容');
  assert((await listOutputBlocks(owner, imported.output.id))[0].content === '## 唯一正文\n导出原文', '导入正文逐字一致');
  let foreignRejected = false;
  try {
    await importWritingOutput(owner, { ...payload, output: { ...payload.output, projectId: crypto.randomUUID() } });
  } catch { foreignRejected = true; }
  assert(foreignRejected, '导入前校验项目归属');
  ok('导入：新输出 + 块逐字保留，越权项目拒绝');

  const artifactCounts = async () => ({
    outputs: await count(client, 'writing_outputs', owner),
    profiles: await count(client, 'writing_task_profiles', owner),
    snapshots: await count(client, 'resolved_profile_snapshots', owner),
    blocks: await count(client, 'output_blocks', owner),
  });
  const assertNoNewArtifacts = async (baseline, label) => {
    const after = await artifactCounts();
    assert(after.outputs === baseline.outputs, `${label}：输出零新增`);
    assert(after.profiles === baseline.profiles, `${label}：Profile 零新增`);
    assert(after.snapshots === baseline.snapshots, `${label}：快照零新增`);
    assert(after.blocks === baseline.blocks, `${label}：块零新增`);
  };
  const baseline = await artifactCounts();
  const duplicatePayload = {
    ...toImport,
    output: { ...toImport.output, title: '重复版本-应回滚' },
    blocks: [...toImport.blocks, { ...toImport.blocks[0], content: '重复版本正文' }],
  };
  let duplicateMessage = '';
  try {
    await importWritingOutput(owner, duplicatePayload);
  } catch (error) {
    duplicateMessage = error instanceof Error ? error.message : '';
  }
  assert(duplicateMessage.includes('重复'), '重复 (ordinal, contentVersion) 被明确拒绝');
  await assertNoNewArtifacts(baseline, '重复版本导入');
  ok('导入原子性：重复 (ordinal, contentVersion) 拒绝且零新增输出/Profile/快照/块');

  const invalidTypePayload = {
    ...toImport,
    output: { ...toImport.output, title: '非法块类型-应回滚' },
    blocks: [{ ...toImport.blocks[0], blockType: 'beat' }],
  };
  let invalidTypeMessage = '';
  try {
    await importWritingOutput(owner, invalidTypePayload);
  } catch (error) {
    invalidTypeMessage = error instanceof Error ? error.message : '';
  }
  assert(invalidTypeMessage.includes('blockType'), '非法 blockType 被明确拒绝');
  await assertNoNewArtifacts(baseline, '非法块类型导入');
  ok('导入原子性：非法 blockType 拒绝且零新增输出/Profile/快照/块');

  const overflowPayload = {
    ...toImport,
    output: { ...toImport.output, title: '数据库阶段失败-应回滚' },
    blocks: [{ ...toImport.blocks[0], contentVersion: 2147483648 }],
  };
  let overflowRejected = false;
  try {
    await importWritingOutput(owner, overflowPayload);
  } catch {
    overflowRejected = true;
  }
  assert(overflowRejected, '块写入阶段失败被拒绝');
  await assertNoNewArtifacts(baseline, '数据库阶段失败导入');
  ok('导入原子性：块写入失败时输出/Profile/快照同事务回滚');

  assert(await count(client, 'chapters', owner) === before.chapters, 'chapters 数量无变化');
  assert(await count(client, 'works', owner) === before.works, 'works 数量无变化');
  assert(await count(client, 'idea_cards', owner) === before.ideaCards, '思想卡无变化');
  assert(await count(client, 'knowledge_sources', owner) === before.knowledge, '知识源无变化');
  ok('资产隔离：导出/导入不触碰项目资产包');

  const channel = await createChannelProfile(owner, {
    family: 'article_platform',
    platformKey: 'unit-test-platform',
    version: '1',
    specJson: { titleMax: 30 },
    source: '测试用例',
    sourceUrl: 'https://example.invalid/spec',
  });
  assert((await listChannelProfiles(owner)).some((p) => p.id === channel.id), '作者可列出自己的渠道 Profile');
  assert(!(await listChannelProfiles(attacker)).some((p) => p.id === channel.id), '他人看不到作者渠道 Profile');
  ok('渠道 Profile：owner 隔离，带来源与版本');

  // ── P11.6 项目资产包 v2：往来源项目补多输出/端点/评价/候选，再往返 ──
  const v2 = {
    chapter1: crypto.randomUUID(), chapter2: crypto.randomUUID(),
    card1: crypto.randomUUID(), card2: crypto.randomUUID(), cardOther: crypto.randomUUID(),
    relationInner: crypto.randomUUID(), relationCross: crypto.randomUUID(),
    output2: crypto.randomUUID(), block1: crypto.randomUUID(), block2: crypto.randomUUID(),
    snapshot1: crypto.randomUUID(), snapshot2: crypto.randomUUID(), profile1: crypto.randomUUID(),
    toolDef: crypto.randomUUID(), selection: crypto.randomUUID(), workflow: crypto.randomUUID(),
    applicability: crypto.randomUUID(), extraction: crypto.randomUUID(), result: crypto.randomUUID(),
    blind: crypto.randomUUID(), group: crypto.randomUUID(),
  };
  await client.query(
    `insert into chapters (id, project_id, idx, title, claim, body)
     values ($1,$2,1,'第一章','要点一','正文一'), ($3,$2,2,'第二章','要点二','正文二')`,
    [v2.chapter1, projectA, v2.chapter2],
  );
  await client.query(
    `insert into idea_cards (id, project_id, owner_id, tag, content, status)
     values ($1,$2,$3,'claim','主张 A','confirmed'), ($4,$2,$3,'claim','主张 B','pending'), ($5,$6,$3,'claim','另一本的主张','confirmed')`,
    [v2.card1, projectA, owner, v2.card2, v2.cardOther, projectB],
  );
  await client.query(
    `insert into idea_relations (id, owner_id, project_id, from_idea_id, to_idea_id, relation_type, source, status, relation_semantic)
     values ($1,$2,$3,$4,$5,'supports','user','confirmed','argument'),
            ($6,$2,$3,$4,$7,'related_to','ai','pending','structure')`,
    [v2.relationInner, owner, projectA, v2.card1, v2.card2, v2.relationCross, v2.cardOther],
  );
  await client.query(
    `insert into writing_outputs (id, owner_id, project_id, title, content_form, primary_purpose, channel_family, audience, task_constraints, workflow_status)
     values ($1,$2,$3,'口播脚本','spoken_script','share','short_video','{}'::jsonb,'{}'::jsonb,'draft')`,
    [v2.output2, owner, projectA],
  );
  await client.query(
    `insert into resolved_profile_snapshots (id, owner_id, output_id, profile_json, model_name)
     values ($1,$2,$3,'{"contentForm":"long_form"}'::jsonb,'test-model'),
            ($4,$2,$5,'{"contentForm":"spoken_script"}'::jsonb,'test-model')`,
    [v2.snapshot1, owner, created.output.id, v2.snapshot2, v2.output2],
  );
  await client.query(
    `insert into output_blocks (id, owner_id, output_id, project_id, ordinal, block_type, content, plain_text, content_version, resolved_profile_snapshot_id, created_by)
     values ($1,$2,$3,$4,2,'section','## 第二小节','第二小节',1,$5,'user'),
            ($6,$2,$7,$4,1,'beat','口播开头','口播开头',1,$8,'ai')`,
    [v2.block1, owner, created.output.id, projectA, v2.snapshot1, v2.block2, v2.output2, v2.snapshot2],
  );
  await client.query(
    `insert into writing_task_profiles (id, owner_id, output_id, project_id, profile_json, version)
     values ($1,$2,$3,$4,'{"contentForm":"long_form"}'::jsonb,2)`,
    [v2.profile1, owner, created.output.id, projectA],
  );
  await client.query('update writing_outputs set latest_resolved_profile_id=$1 where id=$2', [v2.snapshot1, created.output.id]);
  await client.query(
    `insert into tool_definitions (id, owner_id, tool_key, version, display_name, form_scope)
     values ($1,$2,'asset-search','1','素材检索','{long_form}')`,
    [v2.toolDef, owner],
  );
  await client.query(
    `insert into tool_selections (id, owner_id, project_id, snapshot_id, tool_key, version, reason)
     values ($1,$2,$3,$4,'asset-search','1','需要引用素材')`,
    [v2.selection, owner, projectA, v2.snapshot1],
  );
  await client.query(
    `insert into workflow_definitions (id, owner_id, workflow_key, version, form_scope, stage_sequence, output_schema_version)
     values ($1,$2,'long-form-default','1','{long_form}','["outline","draft","review"]'::jsonb,'p11.1')`,
    [v2.workflow, owner],
  );
  await client.query(
    `insert into rule_applicabilities (id, owner_id, rule_id, form_scope, strength, source_type)
     values ($1,$2,'claim','{long_form}','soft','author')`,
    [v2.applicability, owner],
  );
  await client.query(
    `insert into asset_extraction_suggestions (id, owner_id, project_id, chapter_id, object_type, content, content_hash, status, source_chapter_title)
     values ($1,$2,$3,$4,'claim','可复用主张','hash-1','pending','第一章')`,
    [v2.extraction, owner, projectA, v2.chapter1],
  );
  const rubrics = await ensureEvaluationRubrics(owner);
  const rubric = rubrics.find((row) => row.level === 'universal') ?? rubrics[0];
  assert(Boolean(rubric), '作者 Rubric 已就位');
  const criterion = (rubric.criteriaJson[0] && rubric.criteriaJson[0].key) || 'claim_stated';
  await client.query(
    `insert into evaluation_results (id, owner_id, project_id, output_id, block_id, snapshot_id, rubric_id, criterion_key, source, verdict, result_text)
     values ($1,$2,$3,$4,$5,$6,$7,$8,'author','pass','满足')`,
    [v2.result, owner, projectA, created.output.id, v2.block1, v2.snapshot1, rubric.id, criterion],
  );
  await client.query(
    `insert into blind_reviews (id, owner_id, project_id, paired_group_id, output_id, reviewer_alias, source, scores_json)
     values ($1,$2,$3,$4,$5,'读者甲','author','{"clarity":4}'::jsonb)`,
    [v2.blind, owner, projectA, v2.group, v2.output2],
  );

  const sourceChapters = (await client.query('select count(*)::int as n from chapters where project_id=$1', [projectA])).rows[0].n;
  const sourceWorks = (await client.query('select count(*)::int as n from works where project_id=$1', [projectA])).rows[0].n;

  const zip = await exportAssetPackage(owner, projectA);
  assert(zip && zip.length > 0, 'v3 导出应产出 ZIP');
  const entries = decodeZip(zip);
  const names = entries.map((entry) => entry.name.replace(/\.json$/, ''));
  const manifest = JSON.parse(entries.find((entry) => entry.name === 'manifest.json').data.toString());
  assert(manifest.format === 'wengao-asset-v1' && manifest.version === 3, 'manifest 为 v3 且格式名不变');
  for (const section of ['writing_outputs', 'output_blocks', 'resolved_profile_snapshots', 'relation_endpoints', 'evaluation_results', 'blind_reviews', 'asset_extraction_suggestions']) {
    assert(names.includes(section), `v3 包含 ${section} 节`);
  }
  for (const section of ['topics', 'topic_task_links', 'topic_analysis_runs']) {
    assert(names.includes(section), `v3 包含选题节 ${section}`);
  }
  assert(!names.includes('style_preferences'), '项目包不夹带全局偏好');
  assert(manifest.externalEndpointCount >= 1, 'manifest 标记包外端点数');
  const packageOutputs = JSON.parse(entries.find((entry) => entry.name === 'writing_outputs.json').data.toString());
  assert(packageOutputs.length >= 2, '多输出一起导出');
  assert(packageOutputs.every((row) => row.ownerId === undefined), '新节不携带旧 owner id');
  assert(packageOutputs.every((row) => row.contentForm !== undefined && row.audience !== undefined), '输出分类与受众随包导出');
  const packageTopics = JSON.parse(entries.find((entry) => entry.name === 'topics.json').data.toString());
  assert(packageTopics.every((row) => row.ownerId === undefined && row.rawInput !== undefined), '选题节带原文但不带 owner id');
  ok('v3 导出：15 节新数据、无全局偏好、无旧 owner id');

  const v2Pre = await preflightAssetPackage(zip, owner);
  assert(v2Pre.result.ok === true && v2Pre.result.version === 3, 'v3 预检通过');
  assert(v2Pre.result.counts.writing_outputs >= 2, '预检计数正确');
  assert(v2Pre.result.report.skippedSections.some((row) => row.name === 'project_rules'), '预检报告列出被跳过的节');
  ok('v3 预检：逐节计数 + 被跳过的节');

  {
    const tampered = decodeZip(zip);
    const mf = tampered.find((entry) => entry.name === 'manifest.json');
    const obj = JSON.parse(mf.data.toString());
    obj.version = 4;
    mf.data = Buffer.from(JSON.stringify(obj), 'utf8');
    const bad = await preflightAssetPackage(encodeZip(tampered), owner);
    assert(!bad.result.ok && bad.result.reason.includes('版本'), '高版本 v4 明确拒绝');
    const beforeProjects = (await client.query('select count(*)::int as n from projects where owner_id=$1', [owner])).rows[0].n;
    const broken = decodeZip(zip);
    const blockEntry = broken.find((entry) => entry.name === 'output_blocks.json');
    blockEntry.data = Buffer.from('[{"bad":1}]', 'utf8');
    const failedImport = await importAssetPackage(encodeZip(broken), owner);
    assert(!failedImport.ok, '数据节哈希不符时拒绝导入');
    const afterProjects = (await client.query('select count(*)::int as n from projects where owner_id=$1', [owner])).rows[0].n;
    assert(afterProjects === beforeProjects, '导入失败整体回滚，不留半成品');
    ok('v3 失败路径：高版本拒绝 + 篡改包零新增项目');
  }

  const v2Import = await importAssetPackage(zip, owner);
  assert(v2Import.ok === true, `v3 导入应成功：${v2Import.reason ?? ''}`);
  createdProjects.push(v2Import.projectId);
  {
    const outputs = await client.query(
      'select id, title, latest_resolved_profile_id from writing_outputs where project_id=$1',
      [v2Import.projectId],
    );
    assert(outputs.rows.length >= 2, '导入全部输出（原有 + 新增的口播脚本）');
    assert(outputs.rows.every((row) => row.id !== created.output.id), '输出 id 全部重映射');
    const longOutput = outputs.rows.find((row) => row.title === '可迁移输出');
    assert(Boolean(longOutput) && longOutput.latest_resolved_profile_id, '最新快照指针已重映射');
    const blocks = await client.query(
      'select content, resolved_profile_snapshot_id from output_blocks where output_id=$1 order by ordinal',
      [longOutput.id],
    );
    assert(blocks.rows.length === 2, '原有块 + 新增块都导入');
    assert(blocks.rows.some((row) => row.content === '## 第二小节'), '块正文逐字保留');
    const profiles = await client.query('select count(*)::int as n from writing_task_profiles where output_id=$1', [longOutput.id]);
    assert(profiles.rows[0].n >= 1, 'Profile 随输出导入');
    const selections = await client.query('select snapshot_id from tool_selections where project_id=$1', [v2Import.projectId]);
    assert(selections.rows.length === 1, '工具选用导入');
    const snapshotIds = (await client.query('select id from resolved_profile_snapshots where owner_id=$1', [owner])).rows.map((row) => row.id);
    assert(snapshotIds.includes(selections.rows[0].snapshot_id), '工具选用快照重映射到本账号快照');
    const applicability = await client.query('select count(*)::int as n from rule_applicabilities where owner_id=$1 and rule_id=$2', [owner, 'claim']);
    assert(applicability.rows[0].n >= 1, '规则适用范围导入');
    const extraction = await client.query('select chapter_id, content from asset_extraction_suggestions where project_id=$1', [v2Import.projectId]);
    assert(extraction.rows.length === 1 && extraction.rows[0].content === '可复用主张', '沉淀候选导入');
    const newChapters = await client.query('select id from chapters where project_id=$1 order by idx', [v2Import.projectId]);
    assert(extraction.rows[0].chapter_id === newChapters.rows[0].id, '候选章节引用重映射');
    const results = await client.query('select rubric_id, output_id from evaluation_results where project_id=$1', [v2Import.projectId]);
    assert(results.rows.length === 1 && results.rows[0].output_id === longOutput.id, '评价结果随输出导入');
    const rubricIds = (await client.query('select id from evaluation_rubrics where owner_id=$1 or owner_id is null', [owner])).rows.map((row) => row.id);
    assert(rubricIds.includes(results.rows[0].rubric_id), '评价准则按 level/key/version 重连');
    const blind = await client.query('select output_id, paired_group_id from blind_reviews where project_id=$1', [v2Import.projectId]);
    assert(blind.rows.length === 1 && blind.rows[0].paired_group_id !== v2.group, '盲评导入且配对组重建');
    ok('v2 往返：多输出/块/Profile/快照/工具/规则/候选/评价/盲评全部重映射');
  }
  {
    const relations = await client.query('select id from idea_relations where project_id=$1', [v2Import.projectId]);
    assert(relations.rows.length === 1, '包内关系导入，跨项目关系不造悬空边');
    const endpoints = await client.query(
      'select side, target_kind, target_project_id from relation_endpoints where relation_id=$1 order by side',
      [relations.rows[0].id],
    );
    assert(endpoints.rows.length === 2, '关系两端端点齐备');
    assert(endpoints.rows.every((row) => row.target_kind === 'idea_card' && row.target_project_id === v2Import.projectId), '端点目标重映射到新项目');
    const summary = summarizeImportReport(v2Import.report);
    assert(v2Import.report.externalEndpoints.length >= 1, '导入报告列出跨项目外部端点');
    assert(v2Import.report.unmappedRows.some((row) => row.section === 'idea_relations'), '导入报告逐条列出未映射关系');
    assert(summary.hasLoss && summary.sectionCount >= 30, '报告汇总节数并标记有损导入');
    assert(v2Import.report.credentialWarnings.length > 0, '报告保留凭证类警告位');
    ok('v2 报告：端点重映射 + 外部端点/未映射行逐条可见');
  }
  {
    const chaptersNow = (await client.query('select count(*)::int as n from chapters where project_id=$1', [projectA])).rows[0].n;
    const worksNow = (await client.query('select count(*)::int as n from works where project_id=$1', [projectA])).rows[0].n;
    assert(chaptersNow === sourceChapters, '源项目 chapters 未被导入改写');
    assert(worksNow === sourceWorks, '源项目 works 未被导入改写');
    ok('v2 资产隔离：源项目 chapters/works 零改写');
  }

  // ── v1 旧包兼容：只保留原有 20 节、version=1 ──────────────────────
  {
    const legacyNames = new Set([
      'project', 'chapters', 'messages', 'idea_cards', 'idea_relations', 'outline_proposals',
      'interviews', 'audits', 'knowledge_sources', 'project_rules', 'rule_judgments',
      'rule_preferences', 'ablation_experiments', 'ablation_versions', 'ablation_evaluations',
      'ablation_provenance', 'ablation_conclusions', 'works', 'chapter_versions',
      'writing_context_snapshots',
    ]);
    const kept = decodeZip(zip).filter((entry) => entry.name !== 'manifest.json'
      && legacyNames.has(entry.name.replace(/\.json$/, '')));
    const legacyManifest = {
      format: 'wengao-asset-v1',
      version: 1,
      exportedAt: new Date().toISOString(),
      sourceProjectId: projectA,
      idMapping: { projectId: projectA },
      sections: kept.map((entry) => ({
        name: entry.name.replace(/\.json$/, ''),
        count: JSON.parse(entry.data.toString()).length,
        sha256: createHash('sha256').update(entry.data.toString('utf8')).digest('hex'),
      })),
    };
    const v1Zip = encodeZip([
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(legacyManifest), 'utf8') },
      ...kept,
    ]);
    const v1Pre = await preflightAssetPackage(v1Zip, owner);
    assert(v1Pre.result.ok && v1Pre.result.version === 1, 'v1 包预检通过并识别版本');
    assert(v1Pre.result.warnings.some((w) => w.includes('旧版')), 'v1 包提示缺新节');
    const v1Import = await importAssetPackage(v1Zip, owner);
    assert(v1Import.ok === true, `v1 包导入成功：${v1Import.reason ?? ''}`);
    createdProjects.push(v1Import.projectId);
    const outputs = await client.query('select count(*)::int as n from writing_outputs where project_id=$1', [v1Import.projectId]);
    assert(outputs.rows[0].n === 0, 'v1 包缺新节按空数组处理');
    const chs = await client.query('select count(*)::int as n from chapters where project_id=$1', [v1Import.projectId]);
    assert(chs.rows[0].n === 2, 'v1 包章节照常导入');
    assert(v1Import.report.skippedSections.length >= 9, 'v1 包报告同样列出被跳过的节');
    ok('v1 兼容：旧包缺新节按空导入，报告逐条说明');
  }

  console.log(`ALL PASS: P11.1 输出物边界 + P11.6/P12.6 资产包 v3（PASS ${passed} / FAIL ${failed}）`);
} finally {
  const tables = [
    'blind_reviews', 'evaluation_results', 'asset_extraction_suggestions', 'tool_selections',
    'relation_endpoints', 'output_blocks', 'writing_task_profiles', 'resolved_profile_snapshots',
    'writing_outputs', 'rule_applicabilities', 'tool_definitions', 'workflow_definitions',
    'idea_relations', 'idea_cards', 'chapter_versions', 'messages', 'chapters', 'knowledge_sources',
    'works', 'outline_proposals', 'interviews', 'audits', 'style_preferences',
  ];
  for (const o of [owner, attacker]) {
    for (const table of tables) {
      await client.query(`delete from ${table} where owner_id=$1`, [o]).catch(() => {});
    }
    await client.query('delete from evaluation_rubrics where owner_id=$1', [o]).catch(() => {});
    await client.query('delete from confirmation_events where owner_id=$1', [o]).catch(() => {});
    await client.query('delete from channel_profiles where owner_id=$1', [o]).catch(() => {});
    await client.query('delete from projects where owner_id=$1', [o]).catch(() => {});
    await client.query('delete from users where id=$1', [o]).catch(() => {});
  }
  await client.end();
}
if (failed > 0) process.exit(1);
