/**
 * P14.6 轮次幂等、成本上限、失败可见与安全隔离回归（真库；模型用 fetch 注入）。
 * 覆盖需求 §21.2–§21.5：不重复扣费、不永久 running、无配置不冒充、跨 owner/项目拒绝。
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
const { applyInterviewControl } = await import('../lib/agent/interview-control.ts');
const { buildWritingContext } = await import('../lib/agent/writing-context.ts');
const { addIdeaCard, appendMessage, listMessages } = await import('../lib/repo/conversation.ts');
const { getActiveInterview } = await import('../lib/repo/interview-sessions.ts');
const { getTurnResult, saveTurnResult, TurnResultConflictError } = await import('../lib/repo/interview-turns.ts');
const { listLlmCalls } = await import('../lib/repo/agent-context.ts');
const { COACH_OUTPUT_MAX_TOKENS, COACH_PROMPT_VERSION } = await import('../lib/agent/coach-generation.ts');
const { applyP13Migrations } = await import('../scripts/p13-migrate.mjs');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

const config = {
  provider: 'custom', baseUrl: 'https://example.invalid/v1', apiKey: 'sk-secret-must-not-leak',
  model: 'p14-6-test-model', temperature: 0.2, maxTokens: 4096,
};
const payload = {
  question: '你说企业买了工具却没落地，能不能讲一个你亲眼见过的团队，当时谁在用、卡在哪一步？',
  gapType: 'personal_experience',
  interviewGoal: '补一个具体经历',
  expectedMaterialType: '经历',
  evidenceRefs: [],
  rationale: '缺少个人经历锚点',
};
function successFetch(refId, override = {}) {
  const body = { ...payload, ...override, evidenceRefs: [{ type: 'idea_card', id: refId, excerpt: '企业采购 AI 工具不等于真正落地' }] };
  return async () => ({
    ok: true, status: 200,
    json: async () => ({ choices: [{ message: { content: JSON.stringify(body) } }], usage: { prompt_tokens: 120, completion_tokens: 80, total_tokens: 200 } }),
  });
}
const failFetch = async () => ({ ok: false, status: 503, text: async () => 'service unavailable' });

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const otherOwner = crypto.randomUUID();
const project = crypto.randomUUID();
const otherProject = crypto.randomUUID();

try {
  await client.connect();
  await applyP13Migrations(client);
  await client.query('insert into users (id, created_at) values ($1, now()), ($2, now())', [owner, otherOwner]);
  const insertProject = 'insert into projects (id, owner_id, title, premise, reader, promise, model_type, framework_name, framework_parts, boundary, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())';
  await client.query(insertProject, [project, owner, 'P14.6 轮次安全', '企业采购 AI 不等于落地', '编辑', '提醒流程', '方法', '恢复术', JSON.stringify(['案例']), '不编造']);
  await client.query(insertProject, [otherProject, owner, 'P14.6 另一本稿子', '另一条主题', '编辑', '提醒', '方法', '恢复术', JSON.stringify([]), '不编造']);

  const card = await addIdeaCard({
    ownerId: owner, projectId: project, tag: 'mechanism',
    content: '企业采购 AI 工具不等于真正落地', source: 'user', sourceRef: 'p14-6-seed',
  });
  await addIdeaCard({
    ownerId: owner, projectId: project, tag: 'assumption',
    content: '所有企业采购 AI 工具都一定会真正落地', source: 'user', sourceRef: 'p14-6-seed-2',
  });
  const ctx = await buildWritingContext({ ownerId: owner, projectId: project, stage: 'capture' });
  const answer = await appendMessage({
    ownerId: owner, projectId: project, role: 'user', source: 'user',
    content: '我认为真正的卡点是员工没有改变工作流程', turnId: crypto.randomUUID(),
  });

  // 1) 无模型配置：明确提示，不生成伪装成模型的答案，也不产生任何模型调用
  const turn1 = crypto.randomUUID();
  const first = await applyInterviewControl({
    ownerId: owner, projectId: project, action: 'start_interview', context: ctx, config: null, turnId: turn1,
  });
  assert(first.modelStatus === 'unconfigured' && first.text.includes('没有配置可用的模型'), '无配置必须明说不可用');
  assert(!first.text.startsWith('好，我们围绕当前主题继续。'), '规则候选不得冒充模型成功开场');
  assert((await listLlmCalls(owner, project, 'coach-question')).length === 0, '无配置不得产生调用审计');
  const cached1 = await getTurnResult(owner, turn1);
  assert(cached1?.action === 'start_interview' && (cached1.result).turnStatus === 'ok', '无配置轮次保存最终状态而非 running');
  ok('无真实配置：明说不可用、零模型调用、轮次结果已落盘');

  // 2) 同 turnId 重放：即使这次给了成功模型配置，也不得重生成或重复扣费
  const replay = await applyInterviewControl({
    ownerId: owner, projectId: project, action: 'start_interview', context: ctx,
    config, fetchImpl: successFetch(card.id), turnId: turn1,
  });
  assert(replay.text === first.text && replay.question?.text === first.question?.text, '同 turnId 必须原样重放');
  assert((await listLlmCalls(owner, project, 'coach-question')).length === 0, '重放不得再次调用模型');
  const view = await getActiveInterview(owner, project, { type: 'project' });
  assert(view?.questions.length === 1, '重放不得重复生成问题');
  ok('幂等重放：问题、状态、模型调用次数全部不变');

  // 3) 模型失败：fallback 诚实标记，原始回答与问题历史保留，失败状态可识别
  const turn2 = crypto.randomUUID();
  const failedTurn = await applyInterviewControl({
    ownerId: owner, projectId: project, action: 'next_question', context: ctx,
    config, fetchImpl: failFetch, turnId: turn2,
  });
  assert(failedTurn.modelStatus === 'fallback' && failedTurn.text.includes('模型这次没成功'), '模型失败必须明说原因');
  assert(failedTurn.turnStatus === 'failed', '失败轮次必须可识别，不能留在 running');
  assert((await getTurnResult(owner, turn2))?.result.turnStatus === 'failed', '失败状态必须持久化');
  assert((await listMessages(owner, project)).some((m) => m.id === answer.id), '模型失败不丢原始回答');
  const afterFail = await getActiveInterview(owner, project, { type: 'project' });
  assert(afterFail?.session.status === 'active' && afterFail.questions.length === 2, '失败后采访状态与问题历史保留');
  ok('失败处理：如实降级、原话与状态不丢、轮次标记 failed');

  // 4) 成功调用：换一个未覆盖的 gapType（首问已是 personal_experience，门禁会拒绝同角度）
  const turn3 = crypto.randomUUID();
  const nextPayload = {
    question: '你判断流程没变，是采购决策和一线执行之间断在哪一步？',
    gapType: 'mechanism',
  };
  const success = await applyInterviewControl({
    ownerId: owner, projectId: project, action: 'next_question', context: ctx,
    config, fetchImpl: successFetch(card.id, nextPayload), turnId: turn3,
  });
  assert(success.modelStatus === 'model' && success.question?.questionSource === 'ai', '成功调用应标记 model/ai');
  assert(success.question?.evidenceRefs.some((r) => r.id === card.id), '问题来源必须指向真实素材');
  const calls = await listLlmCalls(owner, project, 'coach-question');
  const successCall = calls.find((c) => c.status === 'success');
  assert(successCall?.turnId === turn3 && successCall.promptVersion === COACH_PROMPT_VERSION, '审计记录 turnId 与 Prompt 版本');
  assert(successCall?.params?.coachOutputMaxTokens === COACH_OUTPUT_MAX_TOKENS, '单轮输出 token 必须受限');
  const dump = JSON.stringify(calls);
  assert(!dump.includes('sk-secret-must-not-leak') && !dump.includes(nextPayload.question), '审计不得写入 Key 或完整问题明文');
  ok('模型成功：来源可验证、成本上限入审计、无敏感明文');

  // 5) 跨 owner / 跨项目：轮次结果不可见、不可占用、不可跨项目重放
  assert((await getTurnResult(otherOwner, turn3)) === null, '跨 owner 读取轮次结果必须返回 null');
  let crossOwnerRejected = false;
  try {
    await saveTurnResult({ turnId: turn3, ownerId: otherOwner, projectId: project, sessionId: null, action: 'start_interview', result: {} });
  } catch (error) { crossOwnerRejected = error instanceof TurnResultConflictError; }
  assert(crossOwnerRejected, '跨 owner 占用同一 turnId 必须拒绝');
  let crossProjectRejected = false;
  try {
    await saveTurnResult({ turnId: turn3, ownerId: owner, projectId: otherProject, sessionId: null, action: 'start_interview', result: {} });
  } catch (error) { crossProjectRejected = error instanceof TurnResultConflictError; }
  assert(crossProjectRejected, '跨项目重放同一 turnId 必须拒绝');
  const wrongProject = await applyInterviewControl({
    ownerId: owner, projectId: otherProject, action: 'start_interview', context: ctx, config: null,
    turnId: crypto.randomUUID(),
  });
  assert(wrongProject.turnStatus === 'failed' && wrongProject.text.includes('不一致'), '错配上下文必须拒绝读取');
  const otherView = await getActiveInterview(owner, otherProject, { type: 'project' });
  assert(otherView === null, '错配上下文不得在另一本项目写入采访状态');
  ok('隔离：跨 owner 读取/占用、跨项目重放与错配上下文全部拒绝');

  console.log(`\nRESULT: ${passed} PASS / ${failed} FAIL`);
  if (failed > 0) process.exitCode = 1;
} catch (error) {
  console.error('FAIL: 回归脚本异常', error);
  process.exitCode = 1;
} finally {
  for (const table of [
    'interview_turn_results', 'interview_questions', 'interview_sessions', 'message_intents',
    'idea_cards', 'agent_tasks', 'coach_questions', 'writing_context_snapshots',
    'agent_handoffs', 'llm_calls', 'messages', 'projects',
  ]) {
    await client.query(`delete from ${table} where owner_id=$1 or owner_id=$2`, [owner, otherOwner]).catch(() => undefined);
  }
  await client.query('delete from users where id=$1 or id=$2', [owner, otherOwner]).catch(() => undefined);
  await client.end();
}
