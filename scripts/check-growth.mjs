/**
 * P3 风格与增长真实回归：直连数据库、仓储、DNA/复盘层。
 * 覆盖：DNA 样本不足不编造、确定性统计、归档客观摘要、指标来源纪律、
 * 复盘无数据不编造+降级、有数据降级摘要、单变量校验、反向沉淀、越权拒绝。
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
  getStyleProfile, saveStyleProfile, createWork, getWork, listWorks,
  addWorkMetric, listWorkMetrics, addGrowthExperiment, listGrowthExperiments,
  updateGrowthExperiment,
} = await import('../lib/repo/growth.ts');
const { addIdeaCard, listIdeaCards } = await import('../lib/repo/conversation.ts');
const { computeDna, emptyDna, DNA_DIMENSIONS } = await import('../lib/agent/dna.ts');
const { factSummary, generateRetrospective, containsFabricatedNumber } = await import('../lib/agent/retrospective.ts');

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
const otherProject = crypto.randomUUID();

async function insertProject(id, ownerId) {
  await client.query(
    'insert into projects (id,owner_id,title,premise,reader,promise,model_type,framework_name,framework_parts,boundary,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
    [id, ownerId, 'P3增长回归', '命题', '读者', '承诺', '方法', '恢复术', JSON.stringify(['分类', '确认', '交付']), '条件'],
  );
}

try {
  await client.connect();
  for (const o of [owner, other]) await client.query('insert into users (id,created_at) values ($1,now())', [o]);
  await insertProject(project, owner);
  await insertProject(otherProject, other);

  // 1) DNA 样本不足：五维证据都说样本不足，不臆测
  const sparse = computeDna(['太短'], []);
  assert(DNA_DIMENSIONS.every((d) => sparse.evidence[d].includes('样本不足')), '样本不足时每维都应明说');
  assert(DNA_DIMENSIONS.every((d) => sparse.dimensions[d] === 0), '样本不足时不应该给分');
  ok('DNA 样本不足不编造');

  // 2) DNA 确定性：同一文本两次结果一致，证据含真实数字，不给总分字段
  const bodies = [
    '其实我认为核心是分类。那天我见过一家修理铺，它把报修分成两类。数据显示七成当天完成。',
    '所以我判断第一步是确认零件。比如有一次雨季零件调拨延迟，承诺就不成立。',
    '因此对普通人来说，方法比工具重要。我记得他们后来改了流程。例如把确认前置。',
    '说到底关键是交付。一句话，先分类再确认最后交付。我见过他们这么做。',
  ];
  const cards = [
    { tag: '案例', content: '修理铺', source: 'user' },
    { tag: '案例', content: '另一家铺子', source: 'user' },
    { tag: '方法', content: '确认零件', source: 'user' },
    { tag: '外部', content: '不进画像', source: 'knowledge' },
  ];
  const dna1 = computeDna(bodies, cards);
  const dna2 = computeDna(bodies, cards);
  assert(JSON.stringify(dna1) === JSON.stringify(dna2), '同样输入应得到相同画像');
  assert(dna1.sampleCount >= 3, '应有足够句子参与统计');
  assert(dna1.evidence['语言习惯'].includes('平均句长'), '语言习惯证据应含可数事实');
  assert(dna1.evidence['思想特点'].includes('作者本人素材卡 3 条'), '思想特点只统计 user 卡，排除 knowledge');
  assert(!('总分' in dna1.dimensions) && !JSON.stringify(dna1).includes('综合分'), '不应产生总分字段或综合分');
  ok('DNA 确定性统计：证据可数、只算作者数据、无总分');

  // 3) 画像 upsert：保存后能取回，内容一致
  await saveStyleProfile(owner, { dimensions: dna1.dimensions, evidence: dna1.evidence });
  const got = await getStyleProfile(owner);
  assert(got.dimensions['语言习惯'] === dna1.dimensions['语言习惯'], '画像应能按 owner 取回');
  ok('写作 DNA 按作者 upsert 可取回');

  // 4) 建档：摘要由 API 层用 bookStats 生成客观统计后传入，仓储原样保存
  const { bookStats } = await import('../lib/repo/writing.ts');
  const stats = await bookStats(owner, project);
  assert(stats.chapterCount === 0, '回归项目初始无章节');
  const work = await createWork({ ownerId: owner, projectId: project, title: '测试作品', summary: `归档时：${stats.chapterCount} 章，约 ${stats.hanCount} 字。` });
  assert(work.summary.includes('章') && work.summary.includes('字'), '摘要应为客观统计');
  assert((await listWorks(owner, project)).length === 1, '作品应能按项目列出');
  ok('作品建档：摘要为客观统计、归属正确');

  // 5) 指标来源纪律：只认 manual/file，ai 被拒
  await addWorkMetric({ ownerId: owner, workId: work.id, platform: '公众号', metric: '阅读量', value: '3200', source: 'manual' });
  await addWorkMetric({ ownerId: owner, workId: work.id, platform: '小红书', metric: '收藏率', value: '12%', source: 'file' });
  assert((await listWorkMetrics(owner, work.id)).length === 2, '两条指标应落库');
  await mustThrow(
    () => addWorkMetric({ ownerId: owner, workId: work.id, platform: '公众号', metric: '阅读量', value: '99999', source: 'ai' }),
    '来源为 ai 的指标必须拒绝（禁止编造平台数据）',
  );
  ok('指标来源纪律：manual/file 可录，ai 被拒');

  // 6) 无数据复盘：明说无法分析、不编造、hasData=false
  const workNoData = await createWork({ ownerId: owner, projectId: project, title: '无数据作品' });
  const noDataRetro = await generateRetrospective({ work: workNoData, metrics: [], config: null });
  assert(noDataRetro.degraded && !noDataRetro.hasData, '无数据复盘应降级且标无数据');
  assert(noDataRetro.text.includes('无法做表现分析') && !/\d{3,}/.test(noDataRetro.text), '无数据不应编造任何大数字');
  ok('复盘无数据：如实说明、不编造平台数字');

  // 7) 有数据但无模型：降级为客观摘要，不冒充 AI 分析，不给总分
  const metrics = await listWorkMetrics(owner, work.id);
  const degradedRetro = await generateRetrospective({ work, metrics, config: null });
  assert(degradedRetro.degraded && degradedRetro.hasData, '无模型应降级但保留真实数据');
  assert(degradedRetro.text.includes('3200') && degradedRetro.text.includes('12%'), '摘要应含真实补录数字');
  assert(degradedRetro.text.includes('未生成 AI 分析'), '降级说明不得冒充 AI 分析');
  assert(!degradedRetro.text.includes('总分') && !degradedRetro.text.includes('综合分'), '复盘不应给综合分');
  ok('复盘降级：只用真实指标的客观摘要、不打分');

  // 8) 有模型复盘：注入 fetch 返回分析，标 source=ai；无 TRACE 也可（复盘不是草稿）
  const fakeFetch = async () => new Response(JSON.stringify({
    choices: [{ message: { content: '数据不足处不判断。建议下一步拆解具体案例。' } }],
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  const config = { provider: 'custom', baseUrl: 'https://x.example/v1', apiKey: 'k', model: 'm', temperature: 0.5, maxTokens: 1000 };
  const aiRetro = await generateRetrospective({ work, metrics, config, fetchImpl: fakeFetch });
  assert(!aiRetro.degraded && aiRetro.text.includes('AI 分析（source=ai）'), '真复盘应标 AI 来源');
  assert(aiRetro.text.includes('3200'), 'AI 复盘也不能丢掉真实数据事实摘要');
  ok('复盘有模型：结论标 source=ai、事实仍来自补录');

  // 9) 反向沉淀：复盘结论落成 ai 来源素材卡，带 work 出处，不与原话混
  const insight = aiRetro.text.split('AI 分析（source=ai）：')[1].trim();
  await addIdeaCard({
    ownerId: owner, projectId: project, tag: '复盘洞察', content: insight.slice(0, 2000),
    source: 'ai', sourceRef: `work:${work.id}`, supports: `作品《${work.title}》复盘`,
  });
  const sink = (await listIdeaCards(owner, project)).find((c) => c.sourceRef === `work:${work.id}`);
  assert(sink && sink.source === 'ai' && sink.content.includes('拆解'), '沉淀卡应标 ai 且带复盘内容');
  ok('反向沉淀：结论落 ai 素材卡、带 work 出处');

  // 9b) 编造数字硬闸门：模型输出含未补录的百分比/大数必须被识别并降级
  assert(containsFabricatedNumber('点击率提升了 30%，阅读量破万', metrics), '未补录的百分比应判为编造');
  assert(!containsFabricatedNumber('第一点切中焦虑，第二步给建议。阅读量 3200', metrics), '中文序数和已补录数字不应误判');
  const fakeFabricated = async () => new Response(JSON.stringify({
    choices: [{ message: { content: '这篇文章点击率达到 45%，远高于平均。' } }],
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  const fabricatedRetro = await generateRetrospective({ work, metrics, config, fetchImpl: fakeFabricated });
  assert(fabricatedRetro.degraded && fabricatedRetro.reason === 'AI 输出含未补录的数字', '含编造数字的分析应降级');
  assert(!fabricatedRetro.text.includes('45%'), '编造的数字不得进入复盘正文');
  ok('复盘编造数字硬闸门：未补录百分比被拦截并降级');

  // 10) 增长实验：单变量校验，多变量被拒；状态更新可用
  const exp = await addGrowthExperiment({ ownerId: owner, workId: work.id, hypothesis: '换标题提升点击', variable: '标题' });
  assert(exp.status === 'planned' && exp.variable === '标题', '实验初始状态正确');
  await mustThrow(
    () => addGrowthExperiment({ ownerId: owner, workId: work.id, hypothesis: '同时换标题和开头', variable: '标题，开头' }),
    '逗号分隔的多变量实验必须拒绝',
  );
  await mustThrow(
    () => addGrowthExperiment({ ownerId: owner, workId: work.id, hypothesis: '同时换', variable: '标题和开头' }),
    '中文连接词「和」连接的多变量必须拒绝（无空格也算）',
  );
  await mustThrow(
    () => addGrowthExperiment({ ownerId: owner, workId: work.id, hypothesis: '同时换', variable: '标题与开头' }),
    '中文连接词「与」连接的多变量必须拒绝',
  );
  await updateGrowthExperiment(owner, exp.id, { status: 'done', result: '点击率略升，样本不足', workId: work.id });
  await mustThrow(
    () => updateGrowthExperiment(owner, exp.id, { status: 'done', workId: crypto.randomUUID() }),
    '跨作品更新实验必须拒绝（workId 归属，DEBT-009）',
  );
  const doneExp = (await listGrowthExperiments(owner, work.id)).find((e) => e.id === exp.id);
  assert(doneExp && doneExp.status === 'done' && doneExp.result.includes('样本不足'), '实验结果应可更新并如实记录');
  ok('增长实验：单变量校验 + 状态/结果更新');

  // 11) 越权：他人项目建档被拒、他人作品不可读/不可补录/不可建实验
  await mustThrow(() => createWork({ ownerId: owner, projectId: otherProject, title: '越权' }), '不得在他人项目建档');
  await mustThrow(() => getWork(other, work.id), '他人作品不可读');
  await mustThrow(() => addWorkMetric({ ownerId: other, workId: work.id, platform: 'x', metric: 'y', value: '1', source: 'manual' }), '他人作品不可补录');
  await mustThrow(() => addGrowthExperiment({ ownerId: other, workId: work.id, hypothesis: 'h', variable: 'v' }), '他人作品不可建实验');
  ok('越权拒绝：建档/读/补录/实验全部按 ownerId 隔离');

  console.log('ALL PASS: P3 风格与增长回归全部通过');
} finally {
  await client.query('delete from growth_experiments where owner_id=$1', [owner]);
  await client.query('delete from work_metrics where owner_id=$1', [owner]);
  await client.query('delete from works where owner_id=$1', [owner]);
  await client.query('delete from idea_cards where owner_id=$1', [owner]);
  await client.query('delete from style_profiles where owner_id=$1', [owner]);
  await client.query('delete from projects where id=$1', [project]);
  await client.query('delete from projects where id=$1', [otherProject]);
  for (const o of [owner, other]) await client.query('delete from users where id=$1', [o]);
  await client.end();
}
