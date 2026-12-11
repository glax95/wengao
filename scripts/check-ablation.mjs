/**
 * P5 消融实验真实回归：直连数据库、仓储、引擎层。
 * 覆盖：归属校验/404、原稿只读、apply CAS 与回滚、AI 意见标注、四维不合并、
 * 多变量不可归因、确定性提示、数字防伪造、trace 闸门、降级不冒充。
 * 不锁源码 regex；模型用注入 fetch，不依赖真实网络。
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
  addExperiment, requireExperiment, listExperiments, setExperimentStatus,
  addVersion, listVersions, addEvaluation, listEvaluations,
  setRulePreference, listRulePreferences, applyAblationToChapter,
  restoreAblationToChapter, saveRuleMeta, listRuleMeta, NOT_FOUND,
} = await import('../lib/repo/ablation.ts');
const { addIdeaCard } = await import('../lib/repo/conversation.ts');
const { ensureRuleLibrary, listOwnerRules } = await import('../lib/repo/rules.ts');
const {
  designExperiment, generateVariant, findExperimentOpportunity,
  evaluateDeterministic, analyzeDifference, UNCERTAINTY_NOTE,
} = await import('../lib/agent/ablation.ts');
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
const otherProject = crypto.randomUUID();
const ruleId = crypto.randomUUID();

async function insertProject(id, ownerId) {
  await client.query(
    'insert into projects (id,owner_id,title,premise,reader,promise,model_type,framework_name,framework_parts,boundary,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
    [id, ownerId, 'P5消融回归', '命题', '读者', '承诺', '方法', '恢复术', JSON.stringify(['分类']), '条件'],
  );
}

try {
  await client.connect();
  for (const o of [owner, other]) await client.query('insert into users (id,created_at) values ($1,now())', [o]);
  await insertProject(project, owner);
  await client.query(
    'insert into chapters (id,project_id,idx,title,claim,body,gap,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,now(),now())',
    [chapterId, project, 1, '第一章', '核心观点', '原文第一段。原文第二段。', '删除会缺什么'],
  );

  await client.query(
    'insert into rules (id,owner_id,key,name,rule_text,plain,check_text,origin,stage,ask,built_in,position,created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,false,0,now())',
    [ruleId, owner, `ablation-rule-${ruleId.slice(0, 8)}`, '论据充分', '每个观点要有证据', '说明白', '检查证据', 'custom:回归规则', 'draft', JSON.stringify([])],
  );

  const original = await client.query('select body from chapters where id=$1', [chapterId]);
  const originalBody = original.rows[0].body;

  // 1) 实验创建 + A 版快照，原稿不被改动
  const exp = await addExperiment({ ownerId: owner, projectId: project, chapterId, ruleId, hypothesis: '测试假设' });
  await addVersion({ ownerId: owner, projectId: project, experimentId: exp.id, variant: 'A', title: '第一章', claim: '核心观点', body: originalBody });
  const afterA = await client.query('select body from chapters where id=$1', [chapterId]);
  assert(afterA.rows[0].body === originalBody, 'A 版快照不能改动原章正文');
  ok('A 版快照独立，原稿只读');

  // 2) 越权 404：其他作者与其他项目都拿不到实验
  await mustThrow(() => requireExperiment(other, project, exp.id), '其他作者读实验应被拒');
  await insertProject(otherProject, owner);
  await mustThrow(() => requireExperiment(owner, otherProject, exp.id), '其他项目读实验应被拒');
  ok('实验归属校验（跨作者/跨项目统一 404）');

  // 3) 版本 CAS：旧版本号不能重复更新状态
  await setExperimentStatus(owner, project, exp.id, { status: 'running', expectedVersion: exp.version });
  await mustThrow(
    () => setExperimentStatus(owner, project, exp.id, { status: 'done', expectedVersion: exp.version }),
    '过期版本号的 CAS 更新必须失败',
  );
  ok('实验状态 CAS 防覆盖');

  // 4) 草稿 trace 闸门：没有素材时生成降级，不落 B 版
  const design = designExperiment(
    { id: 'evidence', name: '论据充分', rule: '', plain: '', check: '', origin: '', stage: 'draft', ask: [], enabled: true },
    { idx: 1, title: '第一章', claim: '核心观点', body: originalBody },
  );
  const degraded = await generateVariant({
    ownerId: owner,
    projectId: project,
    config: resolveConfig({ env: {} }),
    design,
    chapter: { idx: 1, title: '第一章', claim: '核心观点', body: originalBody },
    ideaIds: [],
  });
  assert(!degraded.ok && degraded.degraded && degraded.body === '', '无模型/无素材必须降级且不给正文');
  ok('模型未配置/无素材降级不冒充 AI');

  // 5) 注入 fetch：带合法 TRACE 的草稿通过闸门，正文不含 TRACE 标记
  const idea = await addIdeaCard({ ownerId: owner, projectId: project, tag: '案例', content: '修理铺案例', source: 'user' });
  const fakeConfig = {
    provider: 'custom', baseUrl: 'https://llm.example/v1', apiKey: 'k', model: 'm',
    temperature: 0.5, maxTokens: 100,
  };
  const fetchImpl = async () => new Response(JSON.stringify({
    choices: [{ message: { content: `实验版正文。引用素材。\nTRACE: ${idea.id}` } }],
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  const variant = await generateVariant({
    ownerId: owner,
    projectId: project,
    config: fakeConfig,
    design,
    chapter: { idx: 1, title: '第一章', claim: '核心观点', body: originalBody },
    ideaIds: [idea.id],
    fetchImpl,
  });
  assert(variant.ok && variant.trace.includes(idea.id), '合法 TRACE 的草稿应通过闸门');
  assert(!variant.body.includes('TRACE:'), 'TRACE 标记不能混进正文');
  ok('对照版本带有效 trace 且 TRACE 不混入正文');

  // 6) 空 TRACE 一律拒绝落库
  const badFetch = async () => new Response(JSON.stringify({
    choices: [{ message: { content: '一段看起来不错的正文，但没有来源标记。' } }],
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  const noTrace = await generateVariant({
    ownerId: owner, projectId: project, config: fakeConfig, design,
    chapter: { idx: 1, title: '第一章', claim: '核心观点', body: originalBody },
    ideaIds: [idea.id], fetchImpl: badFetch,
  });
  assert(!noTrace.ok && noTrace.body === '', '没有 TRACE 的草稿必须拒绝');
  ok('空 TRACE 不落库');

  // 7) AI 意见标 opinionFlag + 不确定性话术，空证据拒绝入库
  const opinion = await analyzeDifference({
    ownerId: owner, projectId: project, config: fakeConfig, design, original: originalBody, variant: variant.body,
    knownMetrics: [], fetchImpl: async () => new Response(JSON.stringify({
      choices: [{ message: { content: '实验版读起来更自然一些。' } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  });
  assert(opinion && opinion.opinionFlag && opinion.source === 'ai', 'AI 差异分析必须标 model-opinion');
  assert(opinion.summary.includes(UNCERTAINTY_NOTE), 'AI 分析必须附不确定性话术');
  await mustThrow(
    () => addEvaluation({ ownerId: owner, projectId: project, experimentId: exp.id, dimension: 'reading', source: 'ai', summary: 'x', opinionFlag: true, evidence: [] }),
    'AI 定性结论没有证据必须拒绝',
  );
  ok('AI 评价标 model-opinion 且证据不可空');

  // 8) 四维独立，不合并总分
  const deterministic = evaluateDeterministic({
    chapter: { idx: 1, title: '第一章', claim: '核心观点', body: originalBody },
    variantBody: variant.body,
    rules: [],
  });
  assert(!('score' in deterministic.writing) && !('total' in deterministic.writing), '确定性评价不能带总分字段');
  await addEvaluation({ ownerId: owner, projectId: project, experimentId: exp.id, dimension: 'writing', source: 'author', summary: '门禁一致', evidence: ['gates'] });
  await addEvaluation({ ownerId: owner, projectId: project, experimentId: exp.id, dimension: 'reading', source: 'ai', summary: opinion.summary, evidence: opinion.evidence, opinionFlag: true });
  await addEvaluation({ ownerId: owner, projectId: project, experimentId: exp.id, dimension: 'author', source: 'author', summary: '作者偏好 A', evidence: [exp.id] });
  await addEvaluation({ ownerId: owner, projectId: project, experimentId: exp.id, dimension: 'reach', source: 'platform', summary: '暂无已补录的传播数据', evidence: [] });
  const evals = await listEvaluations(owner, project, exp.id);
  assert(evals.length === 4 && new Set(evals.map((e) => e.dimension)).size === 4, '四维评价应分行存储不合并');
  ok('四维评价独立，不给总分');

  // 9) 多变量检测：正文引入别的规则强迹象时标 true
  const multi = await generateVariant({
    ownerId: owner, projectId: project, config: fakeConfig, design,
    chapter: { idx: 1, title: '第一章', claim: '核心观点', body: originalBody },
    ideaIds: [idea.id],
    fetchImpl: async () => new Response(JSON.stringify({
      choices: [{ message: { content: `首先其次。例如比如。最后总结。\nTRACE: ${idea.id}` } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }),
  });
  assert(multi.ok && multi.multiVariable, '同时出现多条规则迹象应标多变量');
  ok('多变量检出后不可归因');

  // 10) 确定性提示：案例密度触发，空章不触发
  const offer = findExperimentOpportunity(
    [{ id: 'evidence', name: '论据充分', rule: '', plain: '', check: '', origin: '', stage: 'draft', ask: [], enabled: true }],
    { idx: 1, title: '第一章', claim: '核心观点', body: '例如一。比如二。案例三。数据显示四。' },
  );
  assert(offer && offer.rule.id === 'evidence', '案例密集时应提示证据规则实验');
  assert(findExperimentOpportunity([], { idx: 1, title: '', claim: '', body: '' }) === null, '空章不应提示实验');
  ok('Q14=A 确定性提示不调模型');

  // 11) 偏好只记用户实际选择，一规则一条当前态
  await setRulePreference({ ownerId: owner, projectId: project, ruleId, experimentId: exp.id, preference: 'keep' });
  await setRulePreference({ ownerId: owner, projectId: project, ruleId, experimentId: exp.id, preference: 'drop' });
  const prefs = await listRulePreferences(owner, project);
  assert(prefs.length === 1 && prefs[0].preference === 'drop', '同一规则应只保留一条当前偏好');
  ok('用户偏好只记实际选择，当前态唯一');

  // 12) 规则补充信息：13 字段的场景类独立表承载，跨作者规则不可挂
  await saveRuleMeta({ ownerId: owner, ruleId, articleType: '公众号', scene: '深度文章', expected: '更紧凑', sideEffect: '说服力下降', priority: 2 });
  await mustThrow(
    () => saveRuleMeta({ ownerId: other, ruleId, articleType: '', scene: '越权', expected: '', sideEffect: '', priority: 0 }),
    '不能给别人的规则写补充信息',
  );
  const meta = await listRuleMeta(owner);
  assert(meta.length === 1 && meta[0].scene === '深度文章', '规则补充信息应独立承载');
  await ensureRuleLibrary(owner);
  const library = await listOwnerRules(owner);
  assert(library.length > 0 && library.every((r) => /^(general|custom|personal|experiment):/.test(r.origin)), '预置规则来源必须带四类受控前缀');
  ok('规则 13 字段用 ruleMeta 承载，来源四类前缀生效且不 ALTER 旧表');

  // 13) 应用回写 CAS：版本不匹配拒绝；匹配则先快照再写入；回滚恢复原文
  await addVersion({ ownerId: owner, projectId: project, experimentId: exp.id, variant: 'B', title: '第一章', claim: '新要点', body: '实验版正文。', ruleChanges: ['论据充分'], trace: [idea.id] });
  await mustThrow(
    () => applyAblationToChapter({
      ownerId: owner, projectId: project, experimentId: exp.id, chapterId,
      expectedBody: '错误的原文', expectedClaim: '核心观点',
      title: '第一章', body: '实验版正文。', claim: '新要点', appliedVariant: 'B',
    }),
    'expectedBody 不匹配应拒绝应用',
  );
  const snap = await applyAblationToChapter({
    ownerId: owner, projectId: project, experimentId: exp.id, chapterId,
    expectedBody: originalBody, expectedClaim: '核心观点',
    title: '第一章', body: '实验版正文。', claim: '新要点',
    trace: [idea.id], appliedVariant: 'B',
  });
  const applied = await client.query('select body from chapters where id=$1', [chapterId]);
  assert(applied.rows[0].body === '实验版正文。', '应用后正文应更新为实验版');
  assert(snap.variant === 'A-applied-before' && snap.body === originalBody, '应用前必须留下原文快照');
  assert(snap.trace.includes(idea.id), '回滚快照必须带上对照版依据 trace');
  const appliedState = await requireExperiment(owner, project, exp.id);
  assert(appliedState.appliedVariant === 'B', '应用状态必须落库，刷新后仍可回滚');
  // 并发保护：正文已被改动时，用旧 expectedBody 回滚必须失败
  await mustThrow(
    () => restoreAblationToChapter({
      ownerId: owner, projectId: project, experimentId: exp.id,
      expectedBody: originalBody, expectedClaim: '核心观点',
    }),
    '正文已变化时回滚必须被 CAS 拒绝',
  );
  await restoreAblationToChapter({
    ownerId: owner, projectId: project, experimentId: exp.id,
    expectedBody: '实验版正文。', expectedClaim: '新要点',
  });
  const restored = await client.query('select body from chapters where id=$1', [chapterId]);
  assert(restored.rows[0].body === originalBody, '回滚应恢复原文');
  const restoredState = await requireExperiment(owner, project, exp.id);
  assert(restoredState.appliedVariant === '', '回滚后必须清空应用状态');
  ok('应用 CAS + 快照回滚，原稿可恢复');

  // 14) 历史实验保留：取消不删记录
  const canceled = await addExperiment({ ownerId: owner, projectId: project, chapterId, ruleId, hypothesis: '取消的' });
  await setExperimentStatus(owner, project, canceled.id, { status: 'cancelled', expectedVersion: canceled.version });
  const list = await listExperiments(owner, project);
  assert(list.some((e) => e.id === canceled.id && e.status === 'cancelled'), '取消的实验应保留历史');
  ok('中途取消保留实验历史，不删记录');

  console.log('check:ablation 全部通过');
} finally {
  await client.query('delete from rule_preferences where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from ablation_evaluations where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from ablation_versions where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from ablation_experiments where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from rule_meta where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from rules where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from chapters where id=$1', [chapterId]).catch(() => {});
  await client.query('delete from projects where id=$1 or id=$2', [project, otherProject]).catch(() => {});
  await client.query('delete from users where id=$1 or id=$2', [owner, other]).catch(() => {});
  await client.end();
}
