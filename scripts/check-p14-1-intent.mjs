/**
 * P14.1 主编意图理解与消息分流回归（真库 + 纯函数，不调真实模型）。
 *
 * 覆盖需求 §16.7 八项验收：纯采访指令、换题、混合意图、纠正、短回答、
 * 暂停、生成大纲不落卡、每条分流可追溯原始消息 id。
 * 另含 P14.0 附录 B 的短回答资产污染复现，验证污染已被阻断。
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
const { classifyMessage } = await import('../lib/agent/message-intents.ts');
const { runTurn } = await import('../lib/agent/orchestrator.ts');
const { appendMessage, listIdeaCards } = await import('../lib/repo/conversation.ts');
const { applyP13Migrations } = await import('../scripts/p13-migrate.mjs');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

/* ---------- 1. 纯函数：意图分类与 span ---------- */
const ask = classifyMessage('再问我一些问题帮助我把这个主题积攒更多素材');
assert(ask.primaryIntent === 'task_instruction', '采访指令应为 task_instruction');
assert(ask.controlAction === 'start_interview', '应识别 start_interview');
assert(ask.shouldExtractContent === false && ask.shouldCreateIdeaCandidate === false, '纯指令不得提取内容');
assert(ask.controlOnly === true && ask.contentText === '', '纯指令内容片段为空');
ok('纯采访指令：只触发采访、不创建观点卡');

const next = classifyMessage('换个问题');
assert(next.primaryIntent === 'conversation_control' && next.controlAction === 'next_question', '换题应识别为 next_question');
assert(next.shouldCreateIdeaCandidate === false, '换题不得创建素材候选');
ok('换个问题：只执行控制动作、不创建观点卡');

const mixedText = '我认为企业真正的问题是员工没有改变工作流程，你再问我一个问题';
const mixed = classifyMessage(mixedText);
assert(mixed.intents.length === 2, '混合消息应拆出两个意图');
assert(mixed.intents.some((i) => i.type === 'content_contribution'), '应有内容贡献');
assert(mixed.intents.some((i) => i.controlAction === 'start_interview'), '应有采访任务');
assert(mixed.contentText === '我认为企业真正的问题是员工没有改变工作流程', '只提取内容片段');
assert(mixed.legacyIntent === 'capture', '混合消息兼容旧路由 capture');
for (const item of mixed.intents) {
  assert(item.textSpan.start >= 0 && item.textSpan.end <= mixedText.length && item.textSpan.start < item.textSpan.end,
    'textSpan 必须落在原消息范围内');
  assert(mixedText.slice(item.textSpan.start, item.textSpan.end).length > 0, 'textSpan 必须对应真实原文');
}
ok('混合意图：内容片段与采访指令拆分，span 可追溯');

const correction = classifyMessage('刚才那个观点不准确，我的意思是流程没有改变');
assert(correction.primaryIntent === 'correction', '纠正应走 correction');
ok('纠正：识别为 correction');

const short = classifyMessage('对', { interviewActive: true });
assert(short.primaryIntent === 'interview_answer', '短回答应绑定采访上下文');
assert(short.shouldCreateIdeaCandidate === false, '「对」不得独立成为观点卡');
ok('短回答：不生成孤立的「对」观点');

const pause = classifyMessage('先到这里');
assert(pause.controlAction === 'pause_interview' && pause.shouldExtractContent === false, '暂停不得提取');
ok('暂停：保留状态语义、不删素材（本阶段先验证不落卡）');

const outline = classifyMessage('根据以上内容生成大纲');
assert(outline.primaryIntent === 'creation_request' && outline.legacyIntent === 'outline', '大纲请求走结构能力');
assert(outline.shouldCreateIdeaCandidate === false, '请求本身不得当成观点');
ok('生成大纲：调用结构能力、不把请求当观点');

const direction = classifyMessage('从个人经历的角度继续问');
assert(direction.controlAction === 'continue_interview' && direction.focusDirection === '经历', '应识别追问角度');
const feedback = classifyMessage('这个问题太泛了');
assert(feedback.primaryIntent === 'feedback', '对问题的评价是 feedback');
const clarify = classifyMessage('你说的流程改造具体指什么？');
assert(clarify.primaryIntent === 'clarification_request', '澄清请求不是新观点');
ok('辅助意图：追问角度 / 反馈 / 澄清均可识别');

const allIntents = new Set(['content_contribution','task_instruction','conversation_control','interview_answer','correction','clarification_request','creation_request','feedback']);
assert(classifyMessage('随便说点什么').intents.every((i) => allIntents.has(i.type)), '意图类型必须在白名单内');
ok('意图枚举白名单：无模型任意字符串进入动作');

/* ---------- 2. 真库：编排层按意图分流 ---------- */
const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const project = crypto.randomUUID();

try {
  await client.connect();
  await applyP13Migrations(client);
  await client.query('insert into users (id, created_at) values ($1, now())', [owner]);
  await client.query(
    'insert into projects (id, owner_id, title, premise, reader, promise, model_type, framework_name, framework_parts, boundary, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
    [project, owner, 'P14.1 分流回归', '命题', '读者', '承诺', '方法', '恢复术', JSON.stringify(['分类']), '边界'],
  );

  const before = (await client.query('select count(*)::int n from idea_cards where owner_id=$1', [owner])).rows[0].n;

  const t1 = await runTurn({ ownerId: owner, projectId: project, text: '再问我一些问题帮助我把这个主题积攒更多素材', config: null });
  assert(t1.intentResult?.controlAction === 'start_interview', '真库：采访指令被识别');
  assert(t1.addedIdeas.length === 0, '真库：纯采访指令不得落素材卡');
  ok('真库：纯采访指令零资产');

  const t2 = await runTurn({ ownerId: owner, projectId: project, text: '换个问题', config: null });
  assert(t2.intentResult?.controlAction === 'next_question', '真库：换题被识别');
  assert(t2.addedIdeas.length === 0, '真库：换题不得落素材卡');
  ok('真库：换题零资产');

  const t3 = await runTurn({ ownerId: owner, projectId: project, text: mixedText, config: null });
  assert(t3.addedIdeas.length === 1, '真库：混合消息只落一张卡');
  assert(t3.addedIdeas[0].content === '我认为企业真正的问题是员工没有改变工作流程', '真库：卡片只含内容片段');
  const mixedUserMessage = t3.messages[0];
  assert(t3.addedIdeas[0].sourceRef === mixedUserMessage.id, '真库：素材来源精确到 message id');
  ok('真库：混合意图只提取内容、来源可追溯');

  // P14.0 附录 B 复现：先放一条带问号的教练消息，再回「对」。
  await appendMessage({
    ownerId: owner, projectId: project, role: 'agent', source: 'ai',
    agentRole: 'thought-coach', content: '你能回忆一个具体场景吗？',
  });
  const cardsBeforeShort = (await client.query('select count(*)::int n from idea_cards where owner_id=$1', [owner])).rows[0].n;
  const t4 = await runTurn({ ownerId: owner, projectId: project, text: '对', config: null });
  const cardsAfterShort = (await client.query('select count(*)::int n from idea_cards where owner_id=$1', [owner])).rows[0].n;
  assert(t4.intentResult?.primaryIntent === 'interview_answer', '短回答应标为采访回答');
  assert(cardsAfterShort === cardsBeforeShort, '短回答不得把 AI 问句写成确认卡');
  ok('资产污染修复：短回答不产生确认思想卡');

  const t5 = await runTurn({ ownerId: owner, projectId: project, text: '根据以上内容生成大纲', config: null });
  assert(t5.intent === 'outline' && t5.addedIdeas.length === 0, '大纲请求不落观点卡');
  ok('真库：大纲请求走结构能力、零资产');

  const audit = await client.query(
    'select message_id, primary_intent, control_action, should_create_candidate, content_text from message_intents where owner_id=$1 order by created_at',
    [owner],
  );
  assert(audit.rows.length === 5, '每轮消息都应有一条意图审计');
  const ids = await client.query('select id from messages where owner_id=$1 and role=$2', [owner, 'user']);
  const idSet = new Set(ids.rows.map((r) => r.id));
  assert(audit.rows.every((r) => idSet.has(r.message_id)), '每条分流都能追溯原始消息 id');
  assert(audit.rows.filter((r) => r.control_action === 'next_question').length === 1, '换题审计落库');
  assert(audit.rows.find((r) => r.content_text.length > 0)?.content_text === '我认为企业真正的问题是员工没有改变工作流程',
    '审计中只记录内容片段');
  ok('意图审计：每次分流关联 message id，纯指令零候选');

  const final = (await client.query('select count(*)::int n from idea_cards where owner_id=$1', [owner])).rows[0].n;
  assert(final === before + 1, '全程只新增混合消息那一张卡');
  ok('资产总量：纯指令/换题/短回答/大纲请求全部零增量');

  console.log(`\nRESULT: ${passed} PASS / ${failed} FAIL`);
  if (failed > 0) process.exitCode = 1;
} catch (error) {
  console.error('FAIL: 回归脚本异常', error);
  process.exitCode = 1;
} finally {
  await client.query('delete from message_intents where owner_id=$1', [owner]).catch(() => undefined);
  await client.query('delete from idea_cards where owner_id=$1', [owner]).catch(() => undefined);
  await client.query('delete from agent_tasks where owner_id=$1', [owner]).catch(() => undefined);
  await client.query('delete from coach_questions where owner_id=$1', [owner]).catch(() => undefined);
  await client.query('delete from writing_context_snapshots where owner_id=$1', [owner]).catch(() => undefined);
  await client.query('delete from agent_handoffs where owner_id=$1', [owner]).catch(() => undefined);
  await client.query('delete from llm_calls where owner_id=$1', [owner]).catch(() => undefined);
  await client.query('delete from messages where owner_id=$1', [owner]).catch(() => undefined);
  await client.query('delete from projects where owner_id=$1', [owner]).catch(() => undefined);
  await client.query('delete from users where id=$1', [owner]).catch(() => undefined);
  await client.end();
}
