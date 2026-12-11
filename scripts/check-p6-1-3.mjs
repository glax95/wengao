/**
 * P6.1-3 消融专项回归：真实仓储 / 真实引擎 / 注入 fetch 抓 body / 真实配额。
 * 覆盖：完整性口径、旧 done 不计结论、system 测量来源、workId 指标范围、
 * 消融与复盘统一 invokeModel（同一 promptHash 审计、一次占用只扣一次）。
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
  addExperiment, addVersion, requireExperiment, setExperimentStatus, setRulePreference, addEvaluation,
  listEvaluations,
} = await import('../lib/repo/ablation.ts');
const { SOURCE_LABELS } = await import('../components/features/ablation-view.ts');
const {
  putProvenance, incompleteExperimentReason, syncAblationConclusion, reachMetricsForExperiment, getConclusion,
} = await import('../lib/repo/ablation-evidence.ts');
const { addIdeaCard } = await import('../lib/repo/conversation.ts');
const { createWork, addWorkMetric } = await import('../lib/repo/growth.ts');
const { generateVariant, analyzeDifference, evaluateDeterministic } = await import('../lib/agent/ablation.ts');
const { generateRetrospective } = await import('../lib/agent/retrospective.ts');
const { quotaStatus } = await import('../lib/llm/quota.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const project = crypto.randomUUID();
const chapterId = crypto.randomUUID();
const ruleId = crypto.randomUUID();

try {
  await client.connect();
  await client.query('insert into users (id, created_at) values ($1, now())', [owner]);
  await client.query(
    'insert into projects (id,owner_id,title,premise,reader,promise,model_type,framework_name,framework_parts,boundary,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
    [project, owner, 'P6.1 消融测试稿', '命题', '读者', '承诺', '方法', '恢复术', JSON.stringify(['分类']), '条件'],
  );
  await client.query(
    'insert into chapters (id,project_id,idx,title,claim,body,gap,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,now(),now())',
    [chapterId, project, 1, '第一章', '核心观点', '维修铺先问现象，再查零件编号。', '缺边界'],
  );
  await client.query(
    'insert into rules (id,owner_id,key,name,rule_text,plain,check_text,origin,stage,ask,built_in,position,created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,false,0,now())',
    [ruleId, owner, `p61-rule-${ruleId.slice(0, 8)}`, '论据充分', '每个观点要有证据', '说明白', '检查证据', 'custom:回归规则', 'draft', JSON.stringify([])],
  );
  const idea = await addIdeaCard({
    ownerId: owner, projectId: project, tag: 'evidence',
    content: '作者观点：先看现场', source: 'user',
  });

  // 1) 生成走 invokeModel：抓 fetch body 验证素材正文与出处，审计 promptHash 与 provenance 一致。
  const design = {
    ruleId, ruleName: '论据充分', hypothesis: '关掉论据看变化', evidenceHints: [],
  };
  const config = {
    provider: 'custom', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test',
    model: 'p61-model', temperature: 0.5, maxTokens: 1000,
  };
  const chapter = { idx: 1, title: '第一章', claim: '核心观点', body: '维修铺先问现象，再查零件编号。' };
  let captured = '';
  const variant = await generateVariant({
    ownerId: owner, projectId: project, config, design, chapter,
    ideaIds: [idea.id],
    ideas: [{
      id: idea.id, content: '报修记录里同一零件反复出现', source: 'knowledge', sourceRef: 'kb-42',
    }],
    fetchImpl: async (_url, init) => {
      captured = String(init?.body ?? '');
      return new Response(JSON.stringify({
        choices: [{ message: { content: `实验版正文，引用报修记录。\nTRACE: ${idea.id}` } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  assert(variant.ok && variant.provenance, '合法生成应带溯源');
  const sent = JSON.parse(captured).messages?.[1]?.content ?? '';
  assert(sent.includes('报修记录里同一零件反复出现') && sent.includes('kb-42'), 'Prompt 必须含素材正文与出处证明');
  const { rows: audits } = await client.query(
    "select prompt_hash, status from llm_calls where owner_id=$1 and project_id=$2 and purpose='ablation-generate'",
    [owner, project],
  );
  assert(audits.length === 1 && audits[0].prompt_hash === variant.provenance?.promptHash,
    'provenance.promptHash 必须等于 invokeModel 审计哈希');
  assert(audits[0].status === 'success', '成功生成留 success 审计');
  ok('消融生成：Prompt 带素材正文/出处，审计哈希与溯源一致');

  // 2) 完整性：缺 B / B 无 trace / 溯源失败 / 多变量都不能作为有效证据。
  const incomplete = await addExperiment({ ownerId: owner, projectId: project, chapterId, ruleId });
  await addVersion({ ownerId: owner, projectId: project, experimentId: incomplete.id, variant: 'A', title: '第一章', claim: '核心观点', body: chapter.body, trace: [] });
  await putProvenance({ ownerId: owner, projectId: project, experimentId: incomplete.id, ruleId, model: 'm', provider: 'custom', promptHash: 'h'.repeat(64), generationStatus: 'ok' });
  assert((await incompleteExperimentReason(owner, project, incomplete)) !== null, '缺 B 版应判不完整');
  await addVersion({ ownerId: owner, projectId: project, experimentId: incomplete.id, variant: 'B', title: '第一章', claim: '核心观点', body: '实验正文', trace: [] });
  assert((await incompleteExperimentReason(owner, project, incomplete)) !== null, 'B 无 trace 应判不完整');
  await client.query('delete from ablation_versions where experiment_id=$1 and variant=$2', [incomplete.id, 'B']);
  await addVersion({ ownerId: owner, projectId: project, experimentId: incomplete.id, variant: 'B', title: '第一章', claim: '核心观点', body: '实验正文', trace: [idea.id] });
  await putProvenance({ ownerId: owner, projectId: project, experimentId: incomplete.id, ruleId, model: 'm', provider: 'custom', promptHash: 'h'.repeat(64), generationStatus: 'failed' });
  assert((await incompleteExperimentReason(owner, project, incomplete)) !== null, '溯源失败应判不完整');
  await putProvenance({ ownerId: owner, projectId: project, experimentId: incomplete.id, ruleId, model: 'm', provider: 'custom', promptHash: 'h'.repeat(64), generationStatus: 'ok' });
  assert((await incompleteExperimentReason(owner, project, incomplete)) === null, '完整实验应可推进');

  const multi = await addExperiment({ ownerId: owner, projectId: project, chapterId, ruleId, multiVariable: true });
  for (const v of ['A', 'B']) {
    await addVersion({ ownerId: owner, projectId: project, experimentId: multi.id, variant: v, title: '第一章', claim: '核心观点', body: '正文', trace: v === 'B' ? [idea.id] : [] });
  }
  await putProvenance({ ownerId: owner, projectId: project, experimentId: multi.id, ruleId, model: 'm', provider: 'custom', promptHash: 'h'.repeat(64), generationStatus: 'ok' });
  assert((await incompleteExperimentReason(owner, project, multi)) !== null, '多变量实验不可作为有效证据');
  ok('完整性：缺 B / 无 trace / 溯源失败 / 多变量全部拦住');

  // 3) 旧 done 实验与挂在它上面的偏好都不推进结论。
  await setExperimentStatus(owner, project, incomplete.id, { status: 'done', expectedVersion: incomplete.version });
  await setExperimentStatus(owner, project, multi.id, { status: 'done', expectedVersion: multi.version });
  const old = await addExperiment({ ownerId: owner, projectId: project, chapterId, ruleId });
  await setExperimentStatus(owner, project, old.id, { status: 'done', expectedVersion: old.version });
  await setRulePreference({ ownerId: owner, projectId: project, ruleId, experimentId: old.id, preference: 'keep' });
  await setRulePreference({ ownerId: owner, projectId: project, ruleId, experimentId: incomplete.id, preference: 'drop' });
  const counted = await syncAblationConclusion(owner, project, ruleId);
  assert(counted.doneExperiments === 1 && counted.nonMultiVariableDone === 1,
    '三条 done 中只有一条完整实验应计入结论');
  assert(counted.explicitPreferences === 1, '挂在旧 done 上的偏好不能计入结论');
  const conclusion = await getConclusion(owner, project, ruleId);
  assert(conclusion?.evidenceCount === 2 && conclusion.status === 'preliminary', '结论证据数=完整实验+有效偏好');
  const decided = await client.query('select decided_variant from ablation_experiments where id=$1', [incomplete.id]);
  assert(decided.rows[0].decided_variant === '', '结论推进不能写 decidedVariant');
  ok('旧证据隔离：不完整 done 与跨实验偏好不计入结论');

  // 4) 程序测量来源 system，作者维度仍保留 author；前端显示「系统测量」。
  const deterministic = evaluateDeterministic({ chapter, variantBody: variant.body, rules: [] });
  assert(deterministic.writing.source === 'system' && deterministic.reading.source === 'system', '程序测量必须标 system');
  const stored = await addEvaluation({
    ownerId: owner, projectId: project, experimentId: incomplete.id,
    dimension: 'writing', source: 'system', summary: '两版门禁一致', evidence: ['gates'],
  });
  assert(stored.source === 'system', 'system 来源可入库');
  // 真实数据契约：评价以 source='system' 落库；前端标签来自 SOURCE_LABELS 静态映射。
  // 这里断言映射对象本身，不读源码文本；UI 渲染需另由浏览器截图验证，脚本不自欺。
  const listed = await listEvaluations(owner, project, incomplete.id);
  assert(listed.some((e) => e.dimension === 'writing' && e.source === 'system'),
    '评价列表（GET 同口径）应回传 system 来源');
  assert(SOURCE_LABELS.system === '系统测量' && SOURCE_LABELS.author === '作者偏好',
    'SOURCE_LABELS 应把 system 映射为系统测量、author 映射为作者偏好');
  ok('评价来源：程序测量标 system，SOURCE_LABELS 映射为系统测量（静态映射，非源码文本断言）');

  // 5) workId 关联：传播指标只取关联作品，不混入同项目另一件作品。
  const workA = await createWork({ ownerId: owner, projectId: project, title: '关联作品' });
  const workB = await createWork({ ownerId: owner, projectId: project, title: '另一件作品' });
  await addWorkMetric({ ownerId: owner, workId: workA.id, platform: '公众号', metric: '阅读量', value: '3200', source: 'manual' });
  await addWorkMetric({ ownerId: owner, workId: workB.id, platform: '小红书', metric: '收藏率', value: '99%', source: 'file' });
  const linked = await addExperiment({ ownerId: owner, projectId: project, chapterId, ruleId, workId: workA.id });
  const scoped = await reachMetricsForExperiment(owner, project, await requireExperiment(owner, project, linked.id));
  assert(scoped.metrics.length === 1 && scoped.metrics[0].value === '3200', '传播指标只能来自关联作品');
  assert(!JSON.stringify(scoped.metrics).includes('99%'), '同项目其它作品指标不得混入');
  const unlinked = await reachMetricsForExperiment(owner, project, await requireExperiment(owner, project, incomplete.id));
  assert(unlinked.workId === null && unlinked.metrics.length === 0, '未关联作品应如实返回空');
  ok('作品关联：传播指标范围不串数据，未关联不伪造');

  // 6) 复盘统一 invokeModel：一次占用一次审计，编造数字退还且留 business_invalid。
  const keyless = {
    provider: 'keyless', baseUrl: 'https://api.example.com/v1', apiKey: 'k',
    model: 'm', temperature: 0.5, maxTokens: 1000,
  };
  const work = await createWork({ ownerId: owner, projectId: project, title: '复盘作品' });
  await addWorkMetric({ ownerId: owner, workId: work.id, platform: '公众号', metric: '阅读量', value: '3200', source: 'manual' });
  const metrics = [];
  const beforeQuota = await quotaStatus(owner, 'keyless');
  const goodRetro = await generateRetrospective({
    ownerId: owner, projectId: project, work, metrics: await (await import('../lib/repo/growth.ts')).listWorkMetrics(owner, work.id),
    config: keyless,
    fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: '只能引用已补录的 3200 阅读量。' } }] }), { status: 200 }),
  });
  assert(!goodRetro.degraded, '真实复盘应成功');
  const afterQuota = await quotaStatus(owner, 'keyless');
  assert(afterQuota.used === beforeQuota.used + 1, '一次复盘只占一次额度');
  const badRetro = await generateRetrospective({
    ownerId: owner, projectId: project, work, metrics: await (await import('../lib/repo/growth.ts')).listWorkMetrics(owner, work.id),
    config: keyless,
    fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: '点击率达到 45%，远超平均。' } }] }), { status: 200 }),
  });
  assert(badRetro.degraded && badRetro.reason === 'AI 输出含未补录的数字', '编造数字应降级');
  const refundedQuota = await quotaStatus(owner, 'keyless');
  assert(refundedQuota.used === beforeQuota.used + 1, '未采纳的分析应退还本次占用');
  const { rows: retroAudits } = await client.query(
    "select status from llm_calls where owner_id=$1 and project_id=$2 and purpose='retrospective' order by created_at",
    [owner, project],
  );
  assert(retroAudits.length >= 2 && retroAudits.some((r) => r.status === 'business_invalid'), '编造数字应留业务拒绝审计');
  ok('复盘调用：统一审计 + 一次占用 + 编造数字退还');

  // 7) AI 差异分析也走统一审计（数字白名单不采纳时同口径退还）。
  const opinion = await analyzeDifference({
    ownerId: owner, projectId: project, config, design,
    original: chapter.body, variant: variant.body, knownMetrics: [],
    fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: '实验版读起来更自然。' } }] }), { status: 200 }),
  });
  assert(opinion?.opinionFlag === true && opinion.source === 'ai', 'AI 意见仍标 model-opinion');
  const { rows: opinionAudits } = await client.query(
    "select status, prompt_hash from llm_calls where owner_id=$1 and project_id=$2 and purpose='ablation-analysis'",
    [owner, project],
  );
  assert(opinionAudits.length === 1 && opinionAudits[0].status === 'success', '差异分析必须留统一审计');
  ok('AI 差异分析：统一 invokeModel 审计');

  console.log('check:p6-1-3 全部通过（真实 AI 未配置，不宣称体验通过）');
} finally {
  // 本脚本直连真实 DATABASE_URL：按本次随机 owner/project 精确清理，单表失败不中断，最终仍 end()。
  await client.query('delete from rule_preferences where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from ablation_evaluations where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from ablation_versions where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from ablation_provenance where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from ablation_conclusions where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from ablation_experiments where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from idea_cards where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from work_metrics where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from works where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from llm_calls where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from llm_quotas where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from rules where owner_id=$1', [owner]).catch(() => {});
  await client.query('delete from chapters where id=$1', [chapterId]).catch(() => {});
  await client.query('delete from projects where id=$1', [project]).catch(() => {});
  await client.query('delete from users where id=$1', [owner]).catch(() => {});
  await client.end();
}
