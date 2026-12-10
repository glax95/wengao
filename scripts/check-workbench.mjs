/**
 * P0 新工作台地基真实回归：直连数据库与仓储/引擎，覆盖
 * 新表迁移、归属校验、版本冲突、驾驶等级默认、旧数据可读、Q9 双签字与自动挡降级。
 * 不锁源码 regex，不造假种子。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) {
  console.error('FAIL: 无 DATABASE_URL');
  process.exit(1);
}
process.env.DATABASE_URL = dbUrl;
const secret = envText.match(/^SESSION_SECRET=(.*)$/m)?.[1]?.trim();
if (!secret) { console.error('FAIL: 无 SESSION_SECRET'); process.exit(1); }
process.env.SESSION_SECRET = secret;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const {
  appendMessage,
  listMessages,
  createAgentTask,
  finishAgentTask,
  addIdeaCard,
  listIdeaCards,
  addKnowledgeSource,
  revokeKnowledgeSource,
  ensureProjectRevision,
  setDriveLevel,
  bumpRevision,
  ownsProject,
} = await import('../lib/repo/conversation.ts');
const { checkChapter } = await import('../lib/standard/gates.ts');
const { auditBook, applySignatures } = await import('../lib/standard/audit.ts');
const { DEFAULT_RULES } = await import('../lib/standard/default-rules.ts');
const { buildBrief, filterDrafts } = await import('../lib/coach/engine.ts');
const { availableAgents, systemPromptFor, levelAtLeast, isValidSource } = await import('../lib/agent/roles.ts');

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
const oldProject = crypto.randomUUID();
const chapterId = crypto.randomUUID();

function insertProject(id, ownerId, title) {
  return client.query(
    'insert into projects (id, owner_id, title, premise, reader, promise, model_type, framework_name, framework_parts, boundary, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
    [id, ownerId, title, '命题', '读者', '承诺', '方法', '恢复术', JSON.stringify(['分类', '确认', '交付']), '零件不足时不成立'],
  );
}

try {
  await client.connect();
  for (const o of [owner, other]) await client.query('insert into users (id, created_at) values ($1, now())', [o]);
  await insertProject(project, owner, '工作台回归');
  await insertProject(oldProject, owner, '旧数据项目');

  // 1) 新表迁移存在
  const { rows: tables } = await client.query(
    "select table_name from information_schema.tables where table_schema='public'",
  );
  const names = new Set(tables.map((t) => t.table_name));
  const needed = ['messages','agent_tasks','idea_cards','knowledge_sources','style_profiles','works','work_metrics','growth_experiments','llm_quotas','project_revisions'];
  assert(needed.every((t) => names.has(t)), '10 张新表应已建');
  ok('新表迁移存在（10 张）');

  // 2) 旧数据不物理回填：新表无该项目的行，但旧表章节可读
  await client.query(
    'insert into chapters (id, project_id, idx, title, claim, body, gap) values ($1,$2,1,$3,$4,$5,$6)',
    [chapterId, oldProject, '现场', '这家修理铺把顾客的报修分成两类，先确认零件再决定能否当天完成，等待时间因此缩短到可预期的范围。', '## 现场\n杭州的修理铺在雨天的午后只有三个人进门，师傅用十二分钟完成检查。', '删掉就没有现场观察'],
  );
  const { rows: oldChapters } = await client.query('select id from chapters where project_id=$1', [oldProject]);
  const { rows: revOld } = await client.query('select * from project_revisions where project_id=$1', [oldProject]);
  assert(oldChapters.length === 1, '旧项目章节应原样可读');
  assert(revOld.length === 0, '旧项目不应物理回填新表');
  ok('旧数据原样可读且不物理回填');

  // 3) 版本行按需初始化，默认 L3（Q7）
  const rev = await ensureProjectRevision(owner, oldProject);
  assert(rev.driveLevel === 'L3' && rev.version === 0, '驾驶等级默认应为 L3、版本为 0');
  await setDriveLevel(owner, oldProject, 'L2');
  const rev2 = await ensureProjectRevision(owner, oldProject);
  assert(rev2.driveLevel === 'L2', '驾驶等级应可改');
  ok('驾驶等级按需初始化、默认 L3、可切换');

  // 4) 消息/素材/任务的归属校验与版本冲突
  await appendMessage({ ownerId: owner, projectId: project, role: 'user', source: 'user', content: '我想写修理铺的分类法' });
  await appendMessage({ ownerId: owner, projectId: project, role: 'agent', source: 'ai', agentRole: 'thought-coach', content: '哪一次现场让你意外？', trace: ['c1'] });
  const msgs = await listMessages(owner, project);
  assert(msgs.length === 2, '消息应写入两条');
  await mustThrow(() => appendMessage({ ownerId: other, projectId: project, role: 'user', source: 'user', content: '假冒' }), '他人不得写消息');
  await mustThrow(() => listMessages(other, project), '他人不得读消息');
  await addIdeaCard({ ownerId: owner, projectId: project, tag: 'scene', content: '雨天午后三个人进门', source: 'user' });
  assert((await listIdeaCards(owner, project)).length === 1, '素材卡应写入');
  await mustThrow(() => listIdeaCards(other, project), '他人不得读素材卡');
  const task = await createAgentTask({ ownerId: owner, projectId: project, agentRole: 'structure-editor' });
  await finishAgentTask({ ownerId: owner, projectId: project, taskId: task.id, expectedVersion: 0, status: 'done', output: { outline: ['现场', '机制'] } });
  await mustThrow(
    () => finishAgentTask({ ownerId: owner, projectId: project, taskId: task.id, expectedVersion: 0, status: 'done' }),
    '版本冲突应抛错，不静默覆盖',
  );
  const v = await bumpRevision(owner, project);
  assert(v === 1, '版本号应递增');
  assert(await ownsProject(owner, project), 'owner 应拥有项目');
  assert(!(await ownsProject(other, project)), '他人不应拥有项目');
  ok('消息/素材/任务归属校验、版本冲突与递增有效');

  // 5) 知识源凭证服务端加密：库里是密文、可解密回原值、不同密文、不下发前端、撤销即清空
  const { listKnowledgeSources, getKnowledgeCredential } = await import('../lib/repo/conversation.ts');
  const { encryptSecret, decryptSecret } = await import('../lib/crypto/secret.ts');
  const src = await addKnowledgeSource({ ownerId: owner, projectId: project, name: '外部库', kind: 'api', credential: 'SECRET-TOKEN' });
  assert(!('credential' in src), '知识源写入返回不得含凭证字段');
  const listed = await listKnowledgeSources(owner, project);
  assert(listed.length === 1 && !('credential' in listed[0]), '知识源列表不得含凭证字段');
  const { rows: rawSrc } = await client.query('select credential from knowledge_sources where id=$1', [src.id]);
  const stored = rawSrc[0]?.credential ?? '';
  assert(stored.startsWith('v1:') && stored !== 'SECRET-TOKEN', '凭证应以 v1 密文入库，不是明文');
  assert(await getKnowledgeCredential(owner, src.id) === 'SECRET-TOKEN', '服务端应能解密回原值');
  assert(encryptSecret('x') !== encryptSecret('x'), '相同明文两次加密应产生不同密文（随机 IV）');
  assert(decryptSecret('garbage') === '', '非法密文应安全返回空串');
  await mustThrow(
    () => addKnowledgeSource({ ownerId: other, projectId: project, name: '假冒', kind: 'api' }),
    '他人不得往本书挂知识源',
  );
  assert(await getKnowledgeCredential(other, src.id) === '', '他人不得解密本书凭证（应返回空串）');
  await revokeKnowledgeSource(owner, src.id);
  const { rows: revoked } = await client.query('select credential, enabled from knowledge_sources where id=$1', [src.id]);
  assert(revoked[0]?.credential === '' && revoked[0]?.enabled === false, '撤销应清空凭证并禁用');
  assert(await getKnowledgeCredential(owner, src.id) === '', '撤销后不应再解出凭证');
  ok('知识源凭证服务端加密、可解密、不下发、他人不可取、撤销即清空');

  // 6) Q9 双签字路径
  const chapter = { idx: 1, title: '现场', claim: '这家修理铺把顾客的报修分成两类，先确认零件再决定能否当天完成，等待时间因此缩短到可预期的范围。', body: '## 现场\n杭州的修理铺在雨天的午后只有三个人进门，师傅用十二分钟完成检查。', gap: '删掉就没有现场观察' };
  const projectInfo = { frameworkName: '恢复术', frameworkParts: ['分类', '确认', '交付'], boundary: '零件不足时不成立', premise: '命题', reader: '读者', promise: '承诺' };
  const base = auditBook(projectInfo, [chapter], DEFAULT_RULES);
  // 样例里 prose 机械初判通过、claim 机械初判未过；用它验证签字的两种前提。
  const passedCore = base.find((i) => i.pass && DEFAULT_RULES.some((r) => r.id === i.id));
  const failedCore = base.find((i) => !i.pass && DEFAULT_RULES.some((r) => r.id === i.id));
  assert(passedCore && failedCore, '样例应同时有机械通过与未过的核心规则');
  const signedCore = applySignatures(base, DEFAULT_RULES, [
    { ruleId: passedCore.id, pass: true, evidence: '第 1 章无 AI 腔', source: 'user', signedBy: 'author' },
  ]);
  assert(signedCore.find((i) => i.id === passedCore.id)?.pass === true, '核心规则机械过+作者签字应通过');
  const aiCore = applySignatures(base, DEFAULT_RULES, [
    { ruleId: passedCore.id, pass: true, evidence: '第 1 章要点不错', source: 'ai', signedBy: 'ai' },
  ]);
  assert(aiCore.find((i) => i.id === passedCore.id)?.pass === false, '核心规则 AI 自判应被拒绝');
  const unsignedCore = applySignatures(base, DEFAULT_RULES, []);
  assert(unsignedCore.find((i) => i.id === passedCore.id)?.pass === false, '核心规则无签字应压为未过');
  // 机械 fail 的核心规则即使有作者签字也不能翻案
  const override = applySignatures(base, DEFAULT_RULES, [
    { ruleId: failedCore.id, pass: true, evidence: '第 1 章我已确认', source: 'user', signedBy: 'author' },
  ]);
  assert(override.find((i) => i.id === failedCore.id)?.pass === false, '机械 fail 的核心规则签字不能翻案');
  // 非核心规则 AI 自判：证据落位才过，空话不过
  const softRule = [{ id: 'book-paragraph', pass: false, evidence: '无机械判定' }];
  const softRules = [{ id: 'book-paragraph', name: '段落', rule: '', plain: '', check: '', origin: '', stage: 'draft', ask: [] }];
  const landed = applySignatures(softRule, softRules, [
    { ruleId: 'book-paragraph', pass: true, evidence: '第 2 段首句是主题句', source: 'ai', signedBy: 'ai' },
  ]);
  assert(landed[0]?.pass === true, '非核心规则 AI 自判证据落位应通过');
  const vague = applySignatures(softRule, softRules, [
    { ruleId: 'book-paragraph', pass: true, evidence: '写得不错', source: 'ai', signedBy: 'ai' },
  ]);
  assert(vague[0]?.pass === false, '非核心规则 AI 自判证据未落位应拒绝');
  const overturned = applySignatures(softRule, softRules, [
    { ruleId: 'book-paragraph', pass: true, evidence: '第 2 段首句', source: 'ai', signedBy: 'ai', overturned: true },
  ]);
  assert(overturned[0]?.pass === false, '作者推翻后 AI 自判应失效');
  // 原本已 pass 的非核心项，一旦被推翻也必须压回未过
  const wasPassing = [{ id: 'book-paragraph', pass: true, evidence: '人工判定通过' }];
  const overturnedPass = applySignatures(wasPassing, softRules, [
    { ruleId: 'book-paragraph', pass: true, evidence: '第 2 段首句', source: 'ai', signedBy: 'ai', overturned: true },
  ]);
  assert(overturnedPass[0]?.pass === false, '已通过的非核心项被推翻也应压回未过');
  // 后到的 pass 不能吃掉先前的推翻
  const mixedSigs = applySignatures(softRule, softRules, [
    { ruleId: 'book-paragraph', pass: true, evidence: '第 2 段首句', source: 'ai', signedBy: 'ai', overturned: true },
    { ruleId: 'book-paragraph', pass: true, evidence: '第 3 段首句', source: 'ai', signedBy: 'ai' },
  ]);
  assert(mixedSigs[0]?.pass === false, '推翻应优先于后到的 pass 签名');
  // AI 自判 source 必须是 ai
  const wrongSource = applySignatures(softRule, softRules, [
    { ruleId: 'book-paragraph', pass: true, evidence: '第 2 段首句', source: 'user', signedBy: 'ai' },
  ]);
  assert(wrongSource[0]?.pass === false, 'AI 自判 source 非 ai 应拒绝');
  ok('Q9 核心签字不翻机械案、非核心 AI 自判须落位、推翻优先且可压回已过项');

  // 7) 自动挡（L3）AI 腔/禁用符号降级为警示，默认仍硬拦截
  const dirtyBody = '## 现场\n这至关重要！杭州的修理铺在雨天午后只有三个人进门，师傅用十二分钟完成检查，作者记下柜台高度与等待时间，并把每一次进店的时间写在纸上，晚上整理成一张可以复查的表，表里只留下能验证的字段。';
  const strict = checkChapter({ claim: chapter.claim, body: dirtyBody, isFirstChapter: false }, DEFAULT_RULES);
  const auto = checkChapter({ claim: chapter.claim, body: dirtyBody, isFirstChapter: false, driveLevel: 'L3' }, DEFAULT_RULES);
  assert(strict.items.some((i) => i.key === 'dirty' && i.level === 'fail'), '默认禁用符号应为 fail');
  assert(auto.items.some((i) => i.key === 'dirty' && i.level === 'warn'), '自动挡禁用符号应降为 warn');
  ok('自动挡硬拦截降级、默认路径不变');

  // 8) 无 trace 的建议段落被过滤，驾驶等级不足不接纳
  const drafts = [
    { text: '有依据的段落', source: 'ai', trace: ['card-1'], role: 'writing-editor', chapterIdx: 1 },
    { text: '无依据的段落', source: 'ai', trace: [], role: 'writing-editor', chapterIdx: 1 },
  ];
  assert(filterDrafts(drafts).length === 1, '空 trace 的草稿应被剔除');
  const brief = buildBrief({
    project: { id: project, title: 't', premise: '', reader: '', promise: '', modelType: '', frameworkName: '', frameworkParts: [], boundary: '' },
    chapter, report: strict, chapterCount: 1, rules: DEFAULT_RULES, driveLevel: 'L2', drafts,
  });
  assert(brief.drafts.length === 1 && brief.drafts[0].trace.length === 1, '协作挡仅接纳有依据草稿');
  ok('无依据草稿拒绝落库、协作挡接纳可溯源草稿');

  // 9) 六角色契约：L0 无 Agent；等级越高可介入角色越多；来源纪律进 system prompt
  assert(availableAgents('L0').length === 0, 'L0 纯手动不应有 Agent 介入');
  assert(Object.keys((await import('../lib/agent/roles.ts')).AGENT_DEFINITIONS).length === 6, '应有六个角色');
  const l1Count = availableAgents('L1').length;
  const l2Count = availableAgents('L2').length;
  assert(l2Count > l1Count && l1Count > 0, '更高驾驶等级应启用更多角色');
  const coachPrompt = systemPromptFor('thought-coach', 'L1');
  assert(coachPrompt.includes('思想优先') && coachPrompt.includes('来源可溯'), 'system prompt 应含来源纪律');
  assert(!levelAtLeast('L2', 'L3'), '等级比较应准确');
  assert(isValidSource('knowledge') && !isValidSource('fake'), '来源标签校验应只认四类');
  const lowLevelDraftPrompt = systemPromptFor('writing-editor', 'L1');
  assert(lowLevelDraftPrompt.includes('不介入'), '写作编辑在 L1 下应不介入（其最低等级为 L2）');
  assert(!availableAgents('L1').some((a) => a.role === 'writing-editor'), 'L1 不应启用写作编辑');
  ok('六角色契约、等级门禁与来源纪律正确');

  console.log('ALL PASS: P0 工作台地基真实回归通过');
} finally {
  await client.query('delete from project_revisions where project_id in (select unnest($1::uuid[]))', [[project, oldProject]]);
  await client.query('delete from messages where project_id in (select unnest($1::uuid[]))', [[project, oldProject]]);
  await client.query('delete from agent_tasks where project_id in (select unnest($1::uuid[]))', [[project, oldProject]]);
  await client.query('delete from idea_cards where project_id in (select unnest($1::uuid[]))', [[project, oldProject]]);
  await client.query('delete from knowledge_sources where owner_id=$1', [owner]);
  await client.query('delete from chapters where id=$1', [chapterId]);
  await client.query('delete from projects where id in (select unnest($1::uuid[]))', [[project, oldProject]]);
  await client.query('delete from users where id in (select unnest($1::uuid[]))', [[owner, other]]);
  await client.end();
}
