/**
 * P6-3 消融实验可信度真实回归：直连数据库、仓储、引擎层。
 * 覆盖：溯源表一实验一条 + 归属校验 + 无明文 Prompt/Key、generateVariant 产出 provenance、
 * 结论状态机只前进不后退 + 证据阈值 + 不回退、结论不污染 P5 偏好与 decidedVariant。
 * 不锁源码 regex；模型用注入 fetch，真实模型未配置不宣称通过。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
const secret = envText.match(/^SESSION_SECRET=(.*)$/m)?.[1]?.trim();
if (!secret) { console.error('FAIL: 无 SESSION_SECRET'); process.exit(1); }
process.env.SESSION_SECRET = secret;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const {
  putProvenance, getProvenance, advanceConclusion, getConclusion,
  listConclusions, refreshConclusionFromEvidence, CONCLUSION_ORDER,
} = await import('../lib/repo/ablation-evidence.ts');
const { addExperiment, setExperimentStatus, setRulePreference, listRulePreferences } = await import('../lib/repo/ablation.ts');
const { addIdeaCard } = await import('../lib/repo/conversation.ts');
const { generateVariant } = await import('../lib/agent/ablation.ts');
const { resolveConfig } = await import('../lib/llm/client.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}
async function mustThrow(fn, msg) {
  let threw = false;
  try { await fn(); } catch { threw = true; }
  assert(threw, msg);
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const other = crypto.randomUUID();
const project = crypto.randomUUID();
const chapterId = crypto.randomUUID();
const ruleId = crypto.randomUUID();
const SECRET = 'sk-p63-secret-value';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

async function insertProject(id, ownerId) {
  await client.query(
    'insert into projects (id,owner_id,title,premise,reader,promise,model_type,framework_name,framework_parts,boundary,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
    [id, ownerId, 'P6-3 溯源回归', '命题', '读者', '承诺', '方法', '恢复术', JSON.stringify(['分类']), '条件'],
  );
}

try {
  await client.connect();
  for (const o of [owner, other]) await client.query('insert into users (id,created_at) values ($1,now())', [o]);
  await insertProject(project, owner);
  await client.query(
    'insert into chapters (id,project_id,idx,title,claim,body,gap,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,now(),now())',
    [chapterId, project, 1, '第一章', '核心观点', '第一段正文。第二段正文。', '删除会缺什么'],
  );
  await client.query(
    'insert into rules (id,owner_id,key,name,rule_text,plain,check_text,origin,stage,ask,built_in,position,created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,false,0,now())',
    [ruleId, owner, `p63-rule-${ruleId.slice(0, 8)}`, '论据充分', '每个观点要有证据', '说明白', '检查证据', 'custom:回归规则', 'draft', JSON.stringify([])],
  );

  // 1) 两张新表存在
  const { rows: tables } = await client.query(
    "select table_name from information_schema.tables where table_schema='public' and table_name in ('ablation_provenance','ablation_conclusions')",
  );
  assert(tables.length === 2, 'P6-3 两张表存在');
  ok('迁移：溯源与结论表就位');

  // 2) 建实验 + provenance 一实验一条 + 归属校验 + 无明文
  const idea = await addIdeaCard({ ownerId: owner, projectId: project, tag: 'evidence', content: '作者观点：先看现场', source: 'user' });
  const exp = await addExperiment({ ownerId: owner, projectId: project, chapterId, ruleId, hypothesis: '关掉论据看变化' });
  const prov = await putProvenance({
    ownerId: owner, projectId: project, experimentId: exp.id, ruleId,
    model: 'test-model', provider: 'custom',
    promptHash: 'abc123hash', params: { temperature: 0.5 },
    ruleBefore: { enabled: true, name: '论据充分' },
    ruleAfter: { enabledForVariant: false, name: '论据充分' },
    conditions: { ideaCount: 1, multiVariable: false },
    generationStatus: 'ok',
  });
  const readProv = await getProvenance(owner, project, exp.id);
  assert(readProv?.model === 'test-model' && readProv.promptHash === 'abc123hash', '溯源写入并读取');
  const prov2 = await putProvenance({
    ownerId: owner, projectId: project, experimentId: exp.id, ruleId,
    model: 'test-model', provider: 'custom', promptHash: 'new-hash', generationStatus: 'ok',
  });
  assert(prov2.id === prov.id, '同一实验溯源只有一条（更新而非新增）');
  const { rows: provCount } = await client.query('select count(*)::int as n from ablation_provenance where experiment_id=$1', [exp.id]);
  assert(provCount[0].n === 1, '溯源一实验一条，不重复');
  await mustThrow(
    () => getProvenance(other, project, exp.id),
    '非归属者读溯源被拒',
  );
  await mustThrow(
    () => putProvenance({ ownerId: other, projectId: project, experimentId: exp.id, ruleId, model: 'x', provider: 'x', promptHash: 'x', generationStatus: 'ok' }),
    '非归属者写溯源被拒',
  );
  // 同 owner 但把别的项目实验 ID 挂到本书：用真实存在的跨项目实验测试三元组校验。
  const foreignProject = crypto.randomUUID();
  await insertProject(foreignProject, owner);
  const foreignExp = await addExperiment({
    ownerId: owner, projectId: foreignProject, chapterId, ruleId, hypothesis: '别的项目实验',
  });
  await mustThrow(
    () => putProvenance({ ownerId: owner, projectId: project, experimentId: foreignExp.id, ruleId, model: 'x', provider: 'x', promptHash: 'x', generationStatus: 'ok' }),
    '同 owner 跨项目实验 ID 写溯源被拒',
  );
  await mustThrow(
    () => putProvenance({ ownerId: owner, projectId: project, experimentId: crypto.randomUUID(), ruleId, model: 'x', provider: 'x', promptHash: 'x', generationStatus: 'ok' }),
    '伪造实验 ID 写溯源被拒',
  );
  assert(!JSON.stringify(readProv).includes(SECRET), '溯源不含明文密钥');
  ok('溯源：一实验一条 + 归属校验 + 无明文');

  // 3) generateVariant 返回 provenance，模型/Prompt 哈希可追溯且无完整 Prompt/Key
  const config = resolveConfig({ baseUrl: 'https://example.invalid/v1', apiKey: SECRET, model: 'test-model', env: {} });
  const result = await generateVariant({
    ownerId: owner, config,
    design: { ruleId, ruleName: '论据充分', hypothesis: '关掉看变化', evidenceHints: [] },
    chapter: { idx: 1, title: '第一章', claim: '核心观点', body: '第一段正文。第二段正文。' },
    ideaIds: [idea.id],
    fetchImpl: async () => jsonResponse({ choices: [{ message: { content: `对照正文。TRACE: ${idea.id}` } }] }),
  });
  assert(result.ok && result.provenance, '生成成功并返回 provenance');
  assert(result.provenance.model === 'test-model' && result.provenance.promptHash.length === 64, 'provenance 含模型与 64 位哈希');
  assert(result.provenance.generationStatus === 'ok', 'provenance 生成状态为 ok');
  assert(!JSON.stringify(result.provenance).includes('第一段正文') && !JSON.stringify(result.provenance).includes(SECRET), 'provenance 不含完整 Prompt 与密钥');
  // 降级也返回 provenance（状态 degraded），不冒充成功
  const degraded = await generateVariant({
    ownerId: owner, projectId: project, config: null,
    design: { ruleId, ruleName: '论据充分', hypothesis: 'x', evidenceHints: [] },
    chapter: { idx: 1, title: '', claim: '', body: '正文' }, ideaIds: [idea.id],
  });
  assert(!degraded.ok && degraded.provenance?.generationStatus === 'degraded', '降级生成也留 provenance 且标 degraded');
  ok('引擎：生成结果带溯源，降级如实标记，无明文');

  // 4) 结论状态机：只前进、阈值升级、证据数不回退
  const c0 = await advanceConclusion({ ownerId: owner, projectId: project, ruleId, evidenceCount: 0 });
  assert(c0.status === 'pending', '0 证据 = 待验证');
  const c1 = await advanceConclusion({ ownerId: owner, projectId: project, ruleId, evidenceCount: 1, summary: '首次完成' });
  assert(c1.status === 'preliminary', '1 证据 = 初步迹象');
  const back = await advanceConclusion({ ownerId: owner, projectId: project, ruleId, evidenceCount: 0 });
  assert(back.status === 'preliminary' && back.evidenceCount === 1, '状态与证据数都不回退');
  const c3 = await advanceConclusion({ ownerId: owner, projectId: project, ruleId, evidenceCount: 3 });
  assert(c3.status === 'supported', '3 证据 = 有证据支持');
  const c6 = await advanceConclusion({ ownerId: owner, projectId: project, ruleId, evidenceCount: 6 });
  assert(c6.status === 'long_term', '6 证据 = 长期稳定');
  assert(JSON.stringify(CONCLUSION_ORDER) === JSON.stringify(['pending','preliminary','supported','long_term']), '状态顺序固定四级');
  await mustThrow(
    () => advanceConclusion({ ownerId: other, projectId: project, ruleId, evidenceCount: 9 }),
    '非归属者写结论被拒',
  );
  const readC = await getConclusion(owner, project, ruleId);
  assert(readC?.status === 'long_term', '结论可读');
  // 并发：同一规则一个写高证据一个写低证据，原子 upsert 后不得回退。
  const concurrentRule = crypto.randomUUID();
  await client.query(
    'insert into rules (id,owner_id,key,name,rule_text,plain,check_text,origin,stage,ask,built_in,position,created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,false,0,now())',
    [concurrentRule, owner, `p63-conc-${concurrentRule.slice(0, 8)}`, '并发规则', '规则', '说明', '检查', 'custom:并发', 'draft', JSON.stringify([])],
  );
  await Promise.all([
    advanceConclusion({ ownerId: owner, projectId: project, ruleId: concurrentRule, evidenceCount: 6 }),
    advanceConclusion({ ownerId: owner, projectId: project, ruleId: concurrentRule, evidenceCount: 1 }),
  ]);
  const afterConc = await getConclusion(owner, project, concurrentRule);
  assert(afterConc?.status === 'long_term' && afterConc.evidenceCount === 6, '并发写结论不回退到低状态');
  ok('结论状态机：只前进 + 阈值升级 + 证据不回退 + 并发安全 + 归属校验');

  // 5) refreshConclusionFromEvidence 按真实证据算，不污染 P5 偏好与 decidedVariant
  const pref = await setRulePreference({ ownerId: owner, projectId: project, ruleId, experimentId: exp.id, preference: 'keep' });
  // 已升到 long_term 的结论，用较低证据数重算不应回退。
  const refreshed = await refreshConclusionFromEvidence({
    ownerId: owner, projectId: project, ruleId, doneExperiments: 1, nonMultiVariableDone: 1, explicitPreferences: 1,
  });
  assert(refreshed.evidenceCount === 6 && refreshed.status === 'long_term', '低证据数重算不回退已升级结论');
  // 另起一条规则，从零验证证据数=非多变量完成+明确偏好。
  const rule2 = crypto.randomUUID();
  await client.query(
    'insert into rules (id,owner_id,key,name,rule_text,plain,check_text,origin,stage,ask,built_in,position,created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,false,0,now())',
    [rule2, owner, `p63-rule2-${rule2.slice(0, 8)}`, '观点先行', '观点在前', '说明白', '检查观点', 'custom:规则2', 'draft', JSON.stringify([])],
  );
  const fresh = await refreshConclusionFromEvidence({
    ownerId: owner, projectId: project, ruleId: rule2, doneExperiments: 1, nonMultiVariableDone: 1, explicitPreferences: 1,
  });
  assert(fresh.evidenceCount === 2 && fresh.status === 'preliminary', '新规则证据数=非多变量完成+明确偏好，单次只到初步');
  const prefs = await listRulePreferences(owner, project);
  assert(prefs.length === 1 && prefs[0].preference === 'keep', '结论推进不改变 P5 偏好');
  const expState = await client.query('select decided_variant from ablation_experiments where id=$1', [exp.id]);
  assert(expState.rows[0].decided_variant === '', '结论推进不写 decidedVariant');
  const conclusions = await listConclusions(owner, project);
  assert(
    [ruleId, rule2, concurrentRule].every((rid) => conclusions.filter((c) => c.ruleId === rid).length === 1),
    '一作者一书一规则一条结论',
  );
  ok('证据隔离：结论按真实证据算且不回退，不污染 P5 偏好与 decidedVariant');

  console.log('check:p6-3 全部通过（真实 AI 能力待配置，未宣称通过）');
} finally {
  await client.end();
}
