/**
 * P11.5 评价体系与多维消融回归（纯函数 + 真库，自清理，不调模型、不读真实配置）。
 * 覆盖：四层 Rubric 种子与幂等、逐项 verdict + 证据纪律、来源不可伪造、
 *      无总分/完成度、盲评样本不足提示、experiment_type 判定与跨形态拒绝、
 *      快照/条件落库、旧 A/B 评价表保持可读、项目删除纳入新表、API/UI/迁移契约。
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
const {
  RUBRIC_SEEDS, RUBRIC_VERSION, MIN_BLIND_PAIRS, aggregateScoreError, blindReviewNote,
  isBlindSampleSufficient, validateEvaluationInput,
} = await import('../lib/p11/evaluation.ts');
const {
  deriveExperimentType, ruleSetFingerprint, validateCondition, validateExperimentType,
} = await import('../lib/p11/ablation-types.ts');
const {
  addBlindReview, addEvaluationResult, addTypedExperiment, ensureEvaluationRubrics,
  listBlindReviewGroups, listEvaluationResults,
} = await import('../lib/repo/evaluation.ts');
const { addExperiment, addEvaluation, listEvaluations } = await import('../lib/repo/ablation.ts');

let passed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) { if (!cond) { console.error(`FAIL: ${msg}`); throw new Error(msg); } }
async function mustThrow(fn, msg) {
  let threw = false;
  try { await fn(); } catch { threw = true; }
  assert(threw, msg);
}
const read = (file) => readFileSync(path.resolve(process.cwd(), file), 'utf8');

// 1) 静态契约：迁移 / schema / API / UI / 脚本一次对齐
{
  const migration = read('db/migrations/0017_p11_evaluation.sql');
  const schemaSql = read('db/schema.sql');
  const schemaTs = read('lib/db/schema.ts');
  const migrate = read('scripts/p11-migrate.mjs');
  const evalRoute = read('app/api/evaluation/route.ts');
  const ablationRoute = read('app/api/ablation/route.ts');
  const panel = read('components/features/EvaluationPanel.tsx');
  const page = read('app/studio/[id]/ablation/page.tsx');

  for (const name of ['evaluation_rubrics', 'evaluation_results', 'blind_reviews']) {
    assert(migration.includes(name), `0017 建表 ${name}`);
    assert(schemaSql.includes(name), `db/schema.sql 含 ${name}`);
  }
  for (const col of ['experiment_type', 'snapshot_id', 'rubric_version', 'condition_json', 'paired_group_id']) {
    assert(migration.includes(col) && schemaSql.includes(col), `0017 扩列 ${col}`);
  }
  assert(/COALESCE\(owner_id/.test(migration), '0017 Rubric 唯一索引按 COALESCE(owner_id) 兜住系统级');
  assert(migration.includes("CHECK (source IN ('ai', 'author', 'reader', 'platform'))"), '0017 评价来源四选一');
  assert(migration.includes("CHECK (verdict IN ('pass', 'fail', 'warn', 'not_applicable'))"), '0017 verdict 四选一');
  assert(migration.includes("CHECK (experiment_type IN ('rule', 'purpose', 'channel', 'multi_factor'))"), '0017 实验类型四选一');
  for (const version of ['0014_p11_core', '0015_p11_rules_tools', '0016_p11_knowledge_closure', '0017_p11_evaluation']) {
    assert(migrate.includes(`'${version}'`), `p11-migrate 保留 ${version}`);
  }
  assert(schemaTs.includes('export const evaluationRubrics') && schemaTs.includes('export const evaluationResults')
    && schemaTs.includes('export const blindReviews') && schemaTs.includes('experimentType'), 'schema.ts 同步新表与扩列');
  assert(evalRoute.includes('requireOwnerId') && evalRoute.includes('assertOwnsProject'), '评价 API 全入口鉴权');
  assert(evalRoute.includes('AI 评价只能由系统写入'), '手工入口拒绝冒充 AI 评价');
  assert(ablationRoute.includes('validateExperimentType') && ablationRoute.includes('addTypedExperiment'), '消融 API 走类型校验');
  assert(panel.includes('/api/evaluation') && page.includes('EvaluationPanel'), '评价面板已挂到消融页');
  assert(JSON.parse(read('package.json')).scripts['check:p11-eval'].length > 0, 'package.json 注册 check:p11-eval');
  ok('静态契约：0017 / schema / API / UI / 脚本齐备');
}

// 2) 纯函数：四层种子与逐项纪律
{
  const levels = new Set(RUBRIC_SEEDS.map((seed) => seed.level));
  assert(['universal', 'form', 'purpose', 'channel'].every((l) => levels.has(l)), '四层 Rubric 种子齐备');
  const universal = RUBRIC_SEEDS.find((seed) => seed.level === 'universal');
  assert(universal.criteria.length === 6, '通用层含忠实度/来源覆盖/遗漏/事实风险/逻辑/表达六项');
  assert(RUBRIC_SEEDS.filter((seed) => seed.level === 'form').map((seed) => seed.rubricKey).join(',')
    === 'form:long_form,form:spoken_script,form:course,form:research_document', '形态层按四形态各一条准则');
  assert(RUBRIC_SEEDS.find((seed) => seed.level === 'purpose').criteria.length === 4, '目的层四项准则');
  assert(RUBRIC_SEEDS.find((seed) => seed.level === 'channel').criteria.length === 4, '渠道层四项准则');

  const base = {
    level: 'universal', rubricKey: 'universal', criterionKey: 'fidelity',
    source: 'author', verdict: 'pass', evidenceRefs: [], enteredBy: 'author',
  };
  assert(validateEvaluationInput(base) === null, '作者自评达标无需证据即可记录');
  assert(validateEvaluationInput({ ...base, verdict: 'fail' })?.includes('证据'), '未达标必须给证据');
  assert(validateEvaluationInput({ ...base, source: 'ai' })?.includes('AI 评价只能由系统写入'), '手工不能冒充 AI');
  assert(validateEvaluationInput({ ...base, source: 'author', enteredBy: 'agent' })?.includes('不得冒充'), '模型不能冒充作者/读者/平台');
  assert(validateEvaluationInput({ ...base, source: 'platform', evidenceRefs: [] })?.includes('附来源'), '平台数据必须附来源');
  assert(validateEvaluationInput({ ...base, source: 'platform', evidenceRefs: ['后台截图 #12'] }) === null, '人工录入的平台数据可记录');
  assert(validateEvaluationInput({ ...base, resultText: '总分 82 分' })?.includes('不产生总分'), '拒绝写总分');
  assert(validateEvaluationInput({ ...base, resultText: '完成度 90%' })?.includes('不产生'), '拒绝写完成度百分比');
  assert(aggregateScoreError('表达清楚') === null, '正常评语不误伤');
  assert(!JSON.stringify({ note: blindReviewNote(2) }).includes('显著'), '盲评提示不吹显著结论');
  ok('四层 Rubric + 逐项 verdict/证据纪律');
}

// 3) 纯函数：盲评样本与实验类型判定
{
  assert(!isBlindSampleSufficient(MIN_BLIND_PAIRS - 1), `少于 ${MIN_BLIND_PAIRS} 对样本不足`);
  assert(blindReviewNote(2).includes('样本不足，仅参考'), '样本不足标「样本不足，仅参考」');
  assert(isBlindSampleSufficient(MIN_BLIND_PAIRS), '达到最低样本线可作参考');
  assert(blindReviewNote(0).includes('还没有'), '零样本不冒充结论');

  assert(deriveExperimentType({ formChanged: false, purposeChanged: false, channelChanged: false, ruleChanged: true }) === 'rule', '同形态换一条规则=rule');
  assert(deriveExperimentType({ formChanged: false, purposeChanged: true, channelChanged: false, ruleChanged: false }) === 'purpose', '同形态换目的=purpose');
  assert(deriveExperimentType({ formChanged: false, purposeChanged: false, channelChanged: true, ruleChanged: false }) === 'channel', '同形态换渠道=channel');
  assert(deriveExperimentType({ formChanged: true, purposeChanged: false, channelChanged: false, ruleChanged: false }) === 'multi_factor', '跨形态必须 multi_factor');
  assert(deriveExperimentType({ formChanged: false, purposeChanged: true, channelChanged: true, ruleChanged: false }) === 'multi_factor', '两维同变也是 multi_factor');
  assert(ruleSetFingerprint(['b', 'a']) === ruleSetFingerprint(['a', 'b']), '规则集指纹与顺序无关');

  const cond = {
    form: 'spoken_script', purpose: 'teach', channelFamily: 'short_video',
    ruleSetHash: ruleSetFingerprint(['r1']), model: 'test-model', baselineForm: 'long_form',
  };
  assert(validateExperimentType('channel', cond)?.includes('multi_factor'), '跨形态标 channel 被拒');
  assert(validateCondition({ ...cond, model: '' })?.includes('模型'), '缺模型即不可归因，拒绝');
  assert(validateCondition({ ...cond, ruleSetHash: '' })?.includes('规则集'), '缺规则集指纹拒绝');
  ok('盲评样本门槛 + 四类实验判定 + 跨形态拒绝');
}

// 4) 真库：种子幂等、逐项评价、来源伪造、盲评、类型扩列、旧表可读
const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const other = crypto.randomUUID();
const project = crypto.randomUUID();
const otherProject = crypto.randomUUID();
const output = crypto.randomUUID();
const outputB = crypto.randomUUID();
const otherOutput = crypto.randomUUID();
const snapshot = crypto.randomUUID();
const otherSnapshot = crypto.randomUUID();
const chapter = crypto.randomUUID();

try {
  await client.connect();
  await applyP11Migrations(client);
  for (const id of [owner, other]) await client.query('insert into users (id) values ($1)', [id]);
  await client.query('insert into projects (id, owner_id, title) values ($1,$2,$3),($4,$2,$5),($6,$7,$8)',
    [project, owner, '评价项目', otherProject, '旁支项目', crypto.randomUUID(), other, '他人项目']);
  for (const [id, pid, oid, title] of [[output, project, owner, '评价输出'], [outputB, project, owner, '第二输出'], [otherOutput, otherProject, owner, '旁支输出']]) {
    await client.query(
      `insert into writing_outputs (id, project_id, owner_id, title, audience, task_constraints) values ($1,$2,$3,$4,'{}'::jsonb,'{}'::jsonb)`,
      [id, pid, oid, title],
    );
  }
  await client.query('insert into resolved_profile_snapshots (id, owner_id, output_id, profile_json) values ($1,$2,$3,\'{}\'::jsonb)', [snapshot, owner, output]);
  await client.query('insert into resolved_profile_snapshots (id, owner_id, output_id, profile_json) values ($1,$2,$3,\'{}\'::jsonb)', [otherSnapshot, other, otherOutput]);
  await client.query('insert into chapters (id, project_id, idx, title, body) values ($1,$2,1,\'章\',\'正文\')', [chapter, project]);

  const seeded = await ensureEvaluationRubrics(owner);
  assert(seeded.length === RUBRIC_SEEDS.length, `首次种入 ${RUBRIC_SEEDS.length} 条 Rubric`);
  assert(seeded.every((row) => row.ownerId === owner), '种子按作者级写入，不污染系统级');
  await ensureEvaluationRubrics(owner);
  const again = await client.query('select count(*)::int as n from evaluation_rubrics where owner_id=$1', [owner]);
  assert(again.rows[0].n === RUBRIC_SEEDS.length, '重复种入幂等，不产生重复准则');
  const universalRubric = seeded.find((row) => row.level === 'universal');
  const channelRubric = seeded.find((row) => row.level === 'channel');

  const authorPass = await addEvaluationResult({
    ownerId: owner, projectId: project, outputId: output, rubricId: universalRubric.id,
    criterionKey: 'fidelity', source: 'author', verdict: 'pass', resultText: '与作者原意一致',
    evidenceRefs: [], snapshotId: snapshot, enteredBy: 'author',
  });
  assert(authorPass.verdict === 'pass' && authorPass.snapshotId === snapshot, '作者自评落库并绑定快照');

  await addEvaluationResult({
    ownerId: owner, projectId: project, outputId: output, rubricId: universalRubric.id,
    criterionKey: 'source_coverage', source: 'ai', verdict: 'warn', resultText: '第二段缺来源',
    evidenceRefs: ['第 2 段第 3 句'], enteredBy: 'agent',
  });
  await addEvaluationResult({
    ownerId: owner, projectId: project, outputId: output, rubricId: channelRubric.id,
    criterionKey: 'platform_spec', source: 'platform', verdict: 'fail', resultText: '超出平台字数上限',
    evidenceRefs: ['后台截图 #12'], enteredBy: 'author',
  });
  await mustThrow(() => addEvaluationResult({
    ownerId: owner, projectId: project, outputId: output, rubricId: universalRubric.id,
    criterionKey: 'fidelity', source: 'ai', verdict: 'pass', enteredBy: 'author',
  }), '手工录入不能标 ai');
  await mustThrow(() => addEvaluationResult({
    ownerId: owner, projectId: project, outputId: output, rubricId: universalRubric.id,
    criterionKey: 'logic', source: 'author', verdict: 'fail', evidenceRefs: [], enteredBy: 'author',
  }), '未达标缺证据被拒');
  await mustThrow(() => addEvaluationResult({
    ownerId: owner, projectId: project, outputId: output, rubricId: universalRubric.id,
    criterionKey: 'logic', source: 'platform', verdict: 'pass', evidenceRefs: [], enteredBy: 'author',
  }), '平台数据缺来源被拒');
  await mustThrow(() => addEvaluationResult({
    ownerId: owner, projectId: project, outputId: output, rubricId: universalRubric.id,
    criterionKey: 'not-a-criterion', source: 'author', verdict: 'pass', enteredBy: 'author',
  }), '不存在的准则被拒');
  await mustThrow(() => addEvaluationResult({
    ownerId: other, projectId: project, outputId: output, rubricId: universalRubric.id,
    criterionKey: 'fidelity', source: 'author', verdict: 'pass', enteredBy: 'author',
  }), '跨 owner 写评价被拒');
  await mustThrow(() => addEvaluationResult({
    ownerId: owner, projectId: project, outputId: output, rubricId: universalRubric.id,
    criterionKey: 'fidelity', source: 'author', verdict: 'pass', snapshotId: otherSnapshot, enteredBy: 'author',
  }), '拿他人快照挂评价被拒');

  const listed = await listEvaluationResults(owner, project, output);
  assert(listed.length === 3, '逐项评价全部可读，不被合并成一条');
  assert(listed.every((row) => row.criterionLabel.length > 0), '每条评价带准则中文名');
  const serialized = JSON.stringify(listed);
  assert(!/总分|完成度|平均分/.test(serialized), '评价结果不含总分/完成度字段');
  ok('逐项评价：来源区分、证据纪律、越权与伪造拒绝');

  const group = crypto.randomUUID();
  await mustThrow(() => addBlindReview({
    ownerId: owner, projectId: project, outputId: output, pairedGroupId: group,
    reviewerAlias: '  ', source: 'reader', scores: { overall: 4 },
  }), '盲评必须有别名');
  await addBlindReview({ ownerId: owner, projectId: project, outputId: output, pairedGroupId: group, reviewerAlias: '读者甲', source: 'reader', scores: { overall: 4 } });
  await addBlindReview({ ownerId: owner, projectId: project, outputId: outputB, pairedGroupId: group, reviewerAlias: '读者乙', source: 'reader', scores: { overall: 3 } });
  const groupsShort = await listBlindReviewGroups(owner, project);
  const shortGroup = groupsShort.find((row) => row.pairedGroupId === group);
  assert(shortGroup.pairCount === 2 && !shortGroup.sufficient && shortGroup.note.includes('样本不足，仅参考'), '两对样本只标「样本不足，仅参考」');
  const outputC = crypto.randomUUID();
  await client.query(`insert into writing_outputs (id, project_id, owner_id, title, audience, task_constraints) values ($1,$2,$3,'第三输出','{}'::jsonb,'{}'::jsonb)`, [outputC, project, owner]);
  await addBlindReview({ ownerId: owner, projectId: project, outputId: outputC, pairedGroupId: group, reviewerAlias: '读者丙', source: 'reader', scores: { overall: 5 } });
  const groupsFull = await listBlindReviewGroups(owner, project);
  const fullGroup = groupsFull.find((row) => row.pairedGroupId === group);
  assert(fullGroup.pairCount === 3 && fullGroup.sufficient, '三对样本达到参考线');
  assert(!/显著/.test(fullGroup.note), '样本达标也不写显著结论');
  ok('配对盲评：别名/样本门槛/不冒充显著结论');

  const condition = {
    form: 'long_form', purpose: 'teach', channelFamily: 'general',
    ruleSetHash: ruleSetFingerprint(['rule-a']), model: 'test-model',
    baselineForm: 'long_form', baselinePurpose: 'explain', baselineChannelFamily: 'general',
  };
  const typed = await addTypedExperiment({
    ownerId: owner, projectId: project, chapterId: chapter, ruleId: crypto.randomUUID(),
    experimentType: 'purpose', condition, snapshotId: snapshot, pairedGroupId: group, hypothesis: '换目的',
  });
  assert(typed.experimentType === 'purpose', '同形态换目的记为 purpose');
  assert(typed.snapshotId === snapshot && typed.rubricVersion === RUBRIC_VERSION, '实验写快照与 rubric 版本');
  assert(typed.conditionJson.form === 'long_form' && typed.conditionJson.model === 'test-model', '实验写生成条件');
  await mustThrow(() => addTypedExperiment({
    ownerId: owner, projectId: project, chapterId: chapter, ruleId: crypto.randomUUID(),
    experimentType: 'channel', condition: { ...condition, form: 'spoken_script' }, snapshotId: snapshot,
  }), '跨形态标 channel 被接口层拒绝');
  await mustThrow(() => addTypedExperiment({
    ownerId: owner, projectId: project, chapterId: chapter, ruleId: crypto.randomUUID(),
    experimentType: 'rule', condition: { ...condition, model: '' }, snapshotId: snapshot,
  }), '缺模型条件的实验被拒');
  await mustThrow(() => addTypedExperiment({
    ownerId: owner, projectId: project, chapterId: chapter, ruleId: crypto.randomUUID(),
    experimentType: 'rule', condition: { ...condition, baselinePurpose: 'explain' }, snapshotId: otherSnapshot,
  }), '拿他人快照建实验被拒');
  ok('多维消融：类型判定、条件与快照落库、跨形态与越权拒绝');

  const legacy = await addExperiment({ ownerId: owner, projectId: project, chapterId: chapter, ruleId: crypto.randomUUID(), hypothesis: '旧 A/B' });
  const legacyRows = await client.query('select experiment_type, condition_json from ablation_experiments where id=$1', [legacy.id]);
  assert(legacyRows.rows[0].experiment_type === 'rule', '旧路径新行默认 experiment_type=rule');
  assert(JSON.stringify(legacyRows.rows[0].condition_json) === '{}', '旧路径不伪造生成条件');
  await addEvaluation({
    ownerId: owner, projectId: project, experimentId: legacy.id,
    dimension: 'writing', source: 'ai', summary: '结构更紧', evidence: ['段落 1'], opinionFlag: true,
  });
  const legacyEvals = await listEvaluations(owner, project, legacy.id);
  assert(legacyEvals.length === 1 && legacyEvals[0].dimension === 'writing', '旧 A/B 评价原样可读');
  ok('旧 A/B：experiment_type 默认 rule，ablation_evaluations 保持可读');
} finally {
  for (const oid of [owner, other]) {
    await client.query('delete from evaluation_results where owner_id=$1', [oid]).catch(() => {});
    await client.query('delete from blind_reviews where owner_id=$1', [oid]).catch(() => {});
    await client.query('delete from evaluation_rubrics where owner_id=$1', [oid]).catch(() => {});
    await client.query('delete from ablation_evaluations where owner_id=$1', [oid]).catch(() => {});
    await client.query('delete from ablation_versions where owner_id=$1', [oid]).catch(() => {});
    await client.query('delete from ablation_experiments where owner_id=$1', [oid]).catch(() => {});
    await client.query('delete from resolved_profile_snapshots where owner_id=$1', [oid]).catch(() => {});
    await client.query('delete from writing_outputs where owner_id=$1', [oid]).catch(() => {});
    await client.query('delete from chapters where project_id in (select id from projects where owner_id=$1)', [oid]).catch(() => {});
    await client.query('delete from projects where owner_id=$1', [oid]).catch(() => {});
  }
  await client.query('delete from users where id=$1 or id=$2', [owner, other]).catch(() => {});
  await client.end();
}

console.log(`ALL PASS: P11.5 评价体系与多维消融回归（${passed} 组断言）`);
