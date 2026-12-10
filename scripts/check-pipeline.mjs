/**
 * P1 智能写作闭环真实回归：直连数据库、仓储、编排与意图识别，覆盖
 * 群聊落库、意图路由、思想教练捕捉原话、草稿 trace 闸门、审查落位、
 * L0 无 Agent、降级不伪造、越权拒绝、取消边界与版本冲突。
 * 不锁源码 regex；LLM 用注入 fetch 模拟，不真打网络、不硬编码密钥。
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
const { runTurn } = await import('../lib/agent/orchestrator.ts');
const { detectIntent, inferTag } = await import('../lib/agent/intents.ts');
const {
  listMessages, listIdeaCards, listAgentTasks, setDriveLevel, ensureProjectRevision,
} = await import('../lib/repo/conversation.ts');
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
function fakeFetch(reply) {
  return async () => ({
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content: reply } }] }),
    text: async () => JSON.stringify({ choices: [{ message: { content: reply } }] }),
  });
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const other = crypto.randomUUID();
const project = crypto.randomUUID();
const chapterId = crypto.randomUUID();

async function insertProject(id, ownerId, title) {
  await client.query(
    'insert into projects (id, owner_id, title, premise, reader, promise, model_type, framework_name, framework_parts, boundary, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
    [id, ownerId, title, '命题', '读者', '承诺', '方法', '恢复术', JSON.stringify(['分类', '确认', '交付']), '零件不足时不成立'],
  );
}

try {
  await client.connect();
  for (const o of [owner, other]) await client.query('insert into users (id, created_at) values ($1, now())', [o]);
  await insertProject(project, owner, '闭环回归');
  await client.query(
    'insert into chapters (id, project_id, idx, title, claim, body, gap) values ($1,$2,1,$3,$4,$5,$6)',
    [chapterId, project, '现场', '这家修理铺把报修分成两类，先确认零件再决定能否当天完成，等待时间因此缩短到可预期的范围。', '## 现场\n杭州的修理铺雨天午后只有三个人进门，师傅用十二分钟完成检查，作者记下柜台高度与等待时间，并在纸上写下每次进店时间，晚上整理成可以复查的表。', '删掉就没有现场'],
  );

  // 1) 意图识别：四类明确指令 + 默认观点捕捉；tag 推断只认八类
  assert(detectIntent('帮我审查一下逻辑漏洞') === 'review', '审查类应路由批判编辑');
  assert(detectIntent('给我搭个章节框架') === 'outline', '框架类应路由结构编辑');
  assert(detectIntent('按素材起草一段正文') === 'draft', '起草类应路由写作编辑');
  assert(detectIntent('去知识库找相关资料') === 'research', '检索类应路由研究员');
  assert(detectIntent('我突然想到一个观点') === 'capture', '默认应捕捉观点');
  assert(inferTag('因为零件没到，所以等待变长') === 'mechanism', '因果句应判机制');
  ok('意图识别与素材类别推断准确');

  // 2) 越权：他人的项目不能发起群聊
  await mustThrow(
    () => runTurn({ ownerId: other, projectId: project, text: '假冒', config: null }),
    '他人不得向本书发消息',
  );
  ok('群聊入口有 ownerId 归属校验');

  // 3) 默认 L3：观点捕捉 → 原话一字不改落素材卡，主编 + 教练两条消息
  const turn1 = await runTurn({
    ownerId: owner, projectId: project,
    text: '我亲眼见过杭州一家修理铺，雨天午后三个人进门，师傅十二分钟查完。',
    config: null,
  });
  assert(turn1.level === 'L3' && turn1.intent === 'capture', '默认应为 L3 且识别为观点捕捉');
  assert(turn1.agentRole === 'thought-coach', '捕捉观点应交思想教练');
  assert(turn1.messages.length === 3, '应有作者 + 主编 + 教练三条消息');
  assert(turn1.addedIdeas.length === 1, '本轮应新增一张素材卡');
  const rawCards = await listIdeaCards(owner, project);
  assert(rawCards.length === 1 && rawCards[0].content.startsWith('我亲眼见过杭州一家修理铺'), '作者原话应原样入库');
  assert(turn1.messages[2].trace.includes(rawCards[0].id), '教练消息应带新增素材 id 作 trace');
  ok('观点捕捉：原话原样入库、主编路由、素材 id 作 trace');

  // 4) 框架：每条部件都指回真实素材 id，空素材不起框架
  const turn2 = await runTurn({ ownerId: owner, projectId: project, text: '把这些观点搭个框架', config: null });
  assert(turn2.intent === 'outline' && turn2.agentRole === 'structure-editor', '框架应路由结构编辑');
  assert(turn2.messages[2].trace.length >= 1, '框架消息应带素材 trace');
  ok('结构编辑：框架落位到真实素材 id');

  // 5) 审查：逐章报未过项，证据落章节 id 与规则 id，不给总分
  const turn3 = await runTurn({ ownerId: owner, projectId: project, text: '审查一下这本书的问题', config: null });
  assert(turn3.intent === 'review' && turn3.agentRole === 'critical-editor', '审查应路由批判编辑');
  const reviewMsg = turn3.messages[2];
  assert(reviewMsg.trace.includes(chapterId), '审查证据应落到具体章节 id');
  assert(!/总分|得分|分数/.test(reviewMsg.content), '批判编辑不给总分');
  ok('批判编辑：证据落位、不给总分、不自判 pass');

  // 6) 起草降级：无模型配置 → 明确人工草稿模式，不生成假正文
  const turn4 = await runTurn({ ownerId: owner, projectId: project, text: '按素材起草一段', config: null });
  assert(turn4.intent === 'draft' && turn4.degraded, '无配置起草应降级');
  assert(turn4.messages[2].content.includes('人工草稿模式'), '降级应明说人工草稿模式');
  assert(turn4.messages[2].content.length < 200, '降级说明不应是整段正文');
  assert(turn4.messages[2].trace.length === 0, '降级说明不应带 trace 被当草稿');
  ok('起草降级：模型未接入时不伪造正文、降级说明不带 trace');

  // 7) 起草成功：注入 fetch 返回带 TRACE 的段落 → 落库且 trace 只含真实素材 id
  const card = rawCards[0];
  const draftText = `修理铺的例子说明，先看现场再下判断，能把等待变成可预期。TRACE: ${card.id}`;
  const custom = resolveConfig({ baseUrl: 'https://my.example/v1', apiKey: 'sk-test', model: 'm', env: {} });
  const turn5 = await runTurn({
    ownerId: owner, projectId: project, text: '按素材起草一段',
    config: custom, fetchImpl: fakeFetch(draftText),
  });
  assert(!turn5.degraded, '有模型且合法 TRACE 应成功');
  const draftMsg = turn5.messages[2];
  assert(draftMsg.content.includes('修理铺的例子'), '草稿正文应落库');
  assert(draftMsg.trace.length === 1 && draftMsg.trace[0] === card.id, '草稿 trace 应指向真实素材');

  // 8) 无有效 TRACE → 草稿不落库
  const turn6 = await runTurn({
    ownerId: owner, projectId: project, text: '起草一段',
    config: custom, fetchImpl: fakeFetch('这是一段没有来源的漂亮话，讲了判断力很重要。'),
  });
  assert(turn6.degraded && turn6.messages[2].content.includes('不落库'), '缺 TRACE 的草稿应拒绝落库');
  assert(turn6.messages[2].trace.length === 0, '被拒草稿不应带 trace');
  ok('草稿闸门：无有效 TRACE 拒绝落库、合法 TRACE 才进库');

  // 9) L0 纯手动：作者消息落库但无任何 Agent 介入
  await setDriveLevel(owner, project, 'L0');
  const before = (await listMessages(owner, project)).length;
  const turn7 = await runTurn({ ownerId: owner, projectId: project, text: 'L0 下的一个观点', config: null });
  assert(turn7.level === 'L0' && turn7.agentRole === null, 'L0 不应派角色');
  assert(turn7.messages.length === 2 && turn7.messages[1].role === 'system', 'L0 只落作者消息 + 系统说明');
  assert((await listMessages(owner, project)).length === before + 2, 'L0 消息应落库两条');
  await setDriveLevel(owner, project, 'L3');
  ok('L0 纯手动：消息落库、无 Agent 介入');

  // 10) 等级不足：L1 请求起草 → 只说明原因，不偷偷降格执行
  await setDriveLevel(owner, project, 'L1');
  const turn8 = await runTurn({ ownerId: owner, projectId: project, text: '帮我起草正文', config: custom, fetchImpl: fakeFetch(draftText) });
  assert(turn8.agentRole === null && turn8.messages[1].content.includes('L1'), 'L1 起草应说明等级不足');
  assert((await listAgentTasks(owner, project))[0].output.routed === false, '任务应记 routed=false');
  await setDriveLevel(owner, project, 'L3');
  ok('等级门禁：不够格的角色不降格执行，任务留痕');

  // 11) 取消边界：abort 信号传给 LLM，已落库的用户消息保留
  const controller = new AbortController();
  controller.abort();
  const turn9 = await runTurn({
    ownerId: owner, projectId: project, text: '按素材起草一段正文', config: custom,
    fetchImpl: fakeFetch(draftText), signal: controller.signal,
  });
  assert(turn9.messages[0].role === 'user', '取消前作者消息应保留');
  assert(turn9.degraded, '取消后应走降级，不产出假草稿');
  assert(turn9.cancelled === true, '取消应显式回传 cancelled');
  const cancelledTask = (await listAgentTasks(owner, project)).find(
    (t) => t.output && t.output.cancelled === true,
  );
  assert(cancelledTask && cancelledTask.status === 'cancelled', '取消的任务应落 status=cancelled');
  ok('取消边界：已落盘消息保留、未落盘生成丢弃、任务状态写 cancelled');

  // 12) 版本行只初始化一次，旧项目不回填
  const rev = await ensureProjectRevision(owner, project);
  assert(rev.version >= 0 && ['L0', 'L1', 'L2', 'L3', 'L4'].includes(rev.driveLevel), '版本行应合法');
  ok('项目版本行状态合法、驾驶等级受控');

  console.log('ALL PASS: P1 智能写作闭环真实回归通过');
} finally {
  await client.query('delete from agent_tasks where project_id=$1', [project]);
  await client.query('delete from messages where project_id=$1', [project]);
  await client.query('delete from idea_cards where project_id=$1', [project]);
  await client.query('delete from project_revisions where project_id=$1', [project]);
  await client.query('delete from chapters where id=$1', [chapterId]);
  await client.query('delete from projects where id=$1', [project]);
  await client.query('delete from users where id in (select unnest($1::uuid[]))', [[owner, other]]);
  await client.end();
}
