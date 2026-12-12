/**
 * P12.2 选题规则与打磨回归：阶段扩展、规则同源、八维框架、提案闸门、规则版本快照。
 */
import { register } from 'node:module';
register('./ts-test-loader.mjs', import.meta.url);

const rules = await import('../lib/standard/rules.ts');
const rubric = await import('../lib/p12/topic-rubric.ts');
const coach = await import('../lib/p12/topic-coach.ts');
const status = await import('../lib/p12/topic-status.ts');

let passed = 0; let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) { if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); } }

for (const stage of ['topic_discovery', 'topic_evaluation', 'topic_development', 'research', 'setup', 'interview', 'outline', 'draft', 'audit']) {
  assert(rules.RULE_STAGES.includes(stage), `阶段 ${stage} 必须在 RULE_STAGES`);
}
ok(`阶段维度：${rules.RULE_STAGES.length} 个阶段，旧值保留、选题三阶段与 research 已加入`);

assert(rubric.TOPIC_QUALITY_DIMENSIONS.length === 8, '八维质量框架齐全');
for (const id of ['problem', 'audience_value', 'specificity', 'tension', 'unique_angle', 'evidence', 'extension', 'task_fit']) {
  assert(rubric.TOPIC_QUALITY_DIMENSIONS.some((d) => d.id === id), `维度 ${id} 存在`);
}
ok('八维框架：问题/受众/具体/张力/角度/证据/延展/适配');

const good = { proposedTitle: '为什么 AI 工具没提高效率', coreQuestion: '问题出在哪里？', strengths: ['有真实经历'], uncertainties: ['缺数据'] };
assert(rubric.validateTopicProposal(good).ok, '合法提案通过');
assert(!rubric.validateTopicProposal({ ...good, coreQuestion: '' }).ok, '无核心问题被拒');
assert(!rubric.validateTopicProposal({ ...good, score: 8 }).ok, '总分被拒（不给总分纪律）');
assert(!rubric.validateTopicProposal(null).ok, '空提案被拒');
ok('提案闸门：必须有核心问题、禁止总分、拒绝空壳');

const ruleRefs = [{ ruleId: 'claim', version: '1', contentHash: 'h', strength: 'soft', canDisable: true, reason: '' }];
const deterministic = coach.buildDeterministicProposal({
  rawInput: 'AI 工具为什么不能自动提高企业效率？', title: '', coreQuestion: '', coreAngle: '',
  intendedAudience: '', evidenceGaps: [], rules: ruleRefs,
});
assert(deterministic.proposedTitle.length > 0 && deterministic.coreQuestion === '', '确定性提案可起标题但不伪造核心问题');
assert(deterministic.keyQuestions.some((q) => q.includes('真正要回答')), '确定性分析会追问核心问题');
assert(deterministic.appliedRuleRefs.length === 1 && deterministic.appliedRuleRefs[0].version === '1', '规则版本进入提案快照');
const chosen = coach.chooseProposal({
  rawInput: 'x', title: '', coreQuestion: '', coreAngle: '', intendedAudience: '', evidenceGaps: [], rules: ruleRefs,
});
assert(chosen.source === 'deterministic', '无模型时明确标确定性而非 AI');
ok('确定性打磨：不编造事实、追问关键缺口、规则版本冻结');

assert(status.confirmedFields([], 'coreQuestion').length === 1, '确认字段机制沿用');

// ---- 真库：规则同源与版本快照 ----
const pg = (await import('pg')).default;
const url = process.env.DATABASE_URL;
assert(!!url, '需要 DATABASE_URL');
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const { applyP12Migrations } = await import('./p12-migrate.mjs');
  await applyP12Migrations(client);
  const owner = '55555555-5555-4555-8555-555555555555';
  await client.query('DELETE FROM topic_analysis_runs WHERE owner_id=$1', [owner]);
  await client.query('DELETE FROM topics WHERE owner_id=$1', [owner]);
  await client.query('DELETE FROM rule_applicabilities WHERE owner_id=$1', [owner]);

  // 规则种子：系统硬规则 + claim 的选题阶段适用范围
  await client.query(`INSERT INTO rule_applicabilities
    (owner_id, rule_id, stage_scope, strength, source_type, version, content_hash, can_disable)
    VALUES ($1,'sys-source-truth','{}','hard','system','1','sys@1',false),
           ($1,'claim',ARRAY['topic_evaluation','topic_development','outline'],'soft','book','1','claim@topic-v1',true)`,
    [owner]);

  const { rows: evalRules } = await client.query(
    `SELECT rule_id, version FROM rule_applicabilities WHERE owner_id=$1 AND $2 = ANY(stage_scope)`,
    [owner, 'topic_evaluation'],
  );
  assert(evalRules.length === 1 && evalRules[0].rule_id === 'claim', '选题阶段只加载映射规则');
  const { rows: hardRules } = await client.query(
    `SELECT rule_id FROM rule_applicabilities WHERE owner_id=$1 AND source_type='system' AND strength='hard' AND can_disable=false`,
    [owner],
  );
  assert(hardRules.length === 1 && hardRules[0].rule_id === 'sys-source-truth', '系统硬规则仍不可关闭');
  ok('真库规则：阶段筛选命中、硬规则保留、无第二套规则表');

  const { rows: [topic] } = await client.query(
    `INSERT INTO topics (owner_id, raw_input, title, status) VALUES ($1,$2,'测试打磨','developing') RETURNING id`,
    [owner, 'AI 工具为什么不能自动提高企业效率？'],
  );
  const proposal = { ...good, appliedRuleRefs: [{ ruleId: 'claim', version: '1', contentHash: 'claim@topic-v1', stage: 'topic_development' }] };
  const { rows: [run] } = await client.query(
    `INSERT INTO topic_analysis_runs (owner_id, topic_id, stage, proposal_json, applied_rules, prompt_version, model_name)
     VALUES ($1,$2,'topic_development',$3::jsonb,$4::jsonb,'p12.2-deterministic-v1','') RETURNING id, applied_rules`,
    [owner, topic.id, JSON.stringify(proposal), JSON.stringify(proposal.appliedRuleRefs)],
  );
  assert(run && Array.isArray(run.applied_rules) && run.applied_rules[0].version === '1', '规则版本随运行冻结');
  const { rows: [after] } = await client.query('SELECT raw_input FROM topics WHERE id=$1', [topic.id]);
  assert(after.raw_input === 'AI 工具为什么不能自动提高企业效率？', '打磨运行不覆盖作者原文');
  ok('真库分析：版本快照落库、原文不被覆盖');

  await client.query('DELETE FROM topic_analysis_runs WHERE owner_id=$1', [owner]);
  await client.query('DELETE FROM topics WHERE owner_id=$1', [owner]);
  await client.query('DELETE FROM rule_applicabilities WHERE owner_id=$1', [owner]);
} finally {
  await client.end();
}

console.log(`\nP12.2 选题规则回归：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
