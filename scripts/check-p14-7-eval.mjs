/**
 * P14.7 固定核心案例 + 20 场景质量评测（真库；模型用 fetch 注入，保证回归可复现）。
 * 覆盖需求 §22.1/§22.2：纯指令、纯观点、混合、回答、短回答、纠正、换问题、
 * 暂停/恢复/结束、指定角度、多观点冲突、经历/案例挖掘、上下文不足、长对话摘要、
 * 跨项目隔离、重复请求、模型失败、固定真实场景。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const { classifyMessage } = await import('../lib/agent/message-intents.ts');
const { runTurn } = await import('../lib/agent/orchestrator.ts');
const { applyInterviewControl } = await import('../lib/agent/interview-control.ts');
const { buildWritingContext } = await import('../lib/agent/writing-context.ts');
const { generateCoachQuestion, qualityGate } = await import('../lib/agent/coach-generation.ts');
const { addIdeaCard, appendMessage, listIdeaCards, listMessages } = await import('../lib/repo/conversation.ts');
const { getActiveInterview } = await import('../lib/repo/interview-sessions.ts');
const { getTurnResult } = await import('../lib/repo/interview-turns.ts');
const { listLlmCalls } = await import('../lib/repo/agent-context.ts');

let passed = 0;
let failed = 0;
const caseIds = [];
function scenario(id, label, cond, detail = '') {
  caseIds.push(id);
  if (cond) { passed += 1; console.log(`PASS [${id}] ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed += 1; console.error(`FAIL [${id}] ${label}${detail ? ` — ${detail}` : ''}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

const config = {
  provider: 'custom', baseUrl: 'https://example.invalid/v1', apiKey: 'sk-eval-only',
  model: 'p14-7-eval-model', temperature: 0.2, maxTokens: 1024,
};
function reply(gapType, cardId, question) {
  return {
    question, gapType,
    interviewGoal: '补一个具体素材',
    expectedMaterialType: '经历',
    evidenceRefs: [{ type: 'idea_card', id: cardId, excerpt: '企业采购 AI 工具不等于真正落地' }],
    rationale: '指向真实素材缺口',
  };
}
function fetchOf(payload) {
  return async () => ({
    ok: true, status: 200,
    json: async () => ({ choices: [{ message: { content: JSON.stringify(payload) } }], usage: { prompt_tokens: 100, completion_tokens: 60, total_tokens: 160 } }),
  });
}
const failFetch = async () => ({ ok: false, status: 503, text: async () => 'unavailable' });

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const otherOwner = crypto.randomUUID();
const projects = [];

async function makeProject(title = 'P14.7 评测稿', premise = '企业采购 AI 工具不等于真正落地') {
  const id = crypto.randomUUID();
  projects.push(id);
  await client.query(
    `insert into projects (id, owner_id, title, premise, reader, promise, model_type, framework_name, framework_parts, boundary, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())`,
    [id, owner, title, premise, '编辑', '提醒流程', '方法', '恢复术', JSON.stringify(['案例']), '不编造'],
  );
  return id;
}
async function seed(projectId, texts) {
  const cards = [];
  for (const [i, text] of texts.entries()) {
    cards.push(await addIdeaCard({
      ownerId: owner, projectId, tag: i === 0 ? 'mechanism' : 'claim',
      content: text, source: 'user', sourceRef: `p14-7-seed-${i}`,
    }));
  }
  return cards;
}

try {
  await client.connect();
  await client.query('insert into users (id, created_at) values ($1, now()), ($2, now())', [owner, otherOwner]);

  // 01 纯指令
  const pureInstruction = classifyMessage('再问我一些问题帮助我把这个主题积攒更多素材');
  scenario('01', '纯指令识别为采访任务且零素材候选',
    pureInstruction.controlAction === 'start_interview' && !pureInstruction.shouldCreateIdeaCandidate && pureInstruction.contentText === '');

  // 02 纯观点
  const pureContent = classifyMessage('我认为企业真正的问题是员工没有改变工作流程');
  scenario('02', '纯观点识别为内容贡献且无控制动作',
    pureContent.primaryIntent === 'content_contribution' && pureContent.shouldCreateIdeaCandidate && !pureContent.controlAction);

  // 03 内容 + 指令混合
  const mixed = classifyMessage('我认为真正的卡点是流程没变，你再问我一个问题');
  scenario('03', '混合消息只提取内容片段并保留控制动作',
    (mixed.controlAction === 'continue_interview' || mixed.controlAction === 'start_interview')
      && mixed.contentText.includes('流程没变') && !mixed.contentText.includes('再问我'),
    mixed.contentText);

  // 04 用户回答
  const answer = classifyMessage('我见过的那次是审批流程完全没改，所以工具只是摆在桌面上', { interviewActive: true });
  scenario('04', '活动采访中的实质回答标为 interview_answer',
    answer.primaryIntent === 'interview_answer' && answer.shouldCreateIdeaCandidate);

  // 05 短回答
  const short = classifyMessage('对');
  scenario('05', '短回答不生成素材候选', short.primaryIntent === 'interview_answer' && !short.shouldCreateIdeaCandidate);

  // 06 纠正
  const correction = classifyMessage('刚才说用户数不对，我的意思是先跑试点');
  scenario('06', '纠正类消息单独识别', correction.primaryIntent === 'correction' && correction.shouldCreateIdeaCandidate);

  // 07 换问题：上一问必须 skipped，新问不重复缺口
  const pSkip = await makeProject();
  const [skipCard] = await seed(pSkip, ['所有企业采购 AI 工具都一定会真正落地']);
  const skipCtx = await buildWritingContext({ ownerId: owner, projectId: pSkip, stage: 'capture' });
  const skipTurn1 = crypto.randomUUID();
  const skipTurn2 = crypto.randomUUID();
  const asked = await applyInterviewControl({ ownerId: owner, projectId: pSkip, action: 'start_interview', context: skipCtx, config, fetchImpl: fetchOf(reply('mechanism', skipCard.id, '你说一定会落地，中间靠什么机制让员工真的改流程？')), turnId: skipTurn1 });
  const skipped = await applyInterviewControl({ ownerId: owner, projectId: pSkip, action: 'next_question', context: skipCtx, config, fetchImpl: fetchOf(reply('personal_experience', skipCard.id, '你亲眼见过哪个团队先改了审批流程？当时谁在用、用了多久？')), turnId: skipTurn2 });
  const skipView = await getActiveInterview(owner, pSkip, { type: 'project' });
  scenario('07', '换问题：旧问题 skipped，新问题指向另一个缺口',
    skipView?.questions[0]?.status === 'skipped' && skipped.question?.gapType !== asked.question?.gapType && skipped.text.includes(skipped.question.text),
    `${asked.question?.gapType} → ${skipped.question?.gapType}`);

  // 08 暂停
  const pPause = await makeProject();
  const [pauseCard] = await seed(pPause, ['所有企业采购 AI 工具都一定会真正落地']);
  const pauseCtx = await buildWritingContext({ ownerId: owner, projectId: pPause, stage: 'capture' });
  await applyInterviewControl({ ownerId: owner, projectId: pPause, action: 'start_interview', context: pauseCtx, config, fetchImpl: fetchOf(reply('mechanism', pauseCard.id, '你说一定会落地，靠什么机制让员工改流程？')) });
  const paused = await applyInterviewControl({ ownerId: owner, projectId: pPause, action: 'pause_interview', context: pauseCtx });
  scenario('08', '暂停后状态为 paused 且问题保留',
    paused.status === 'paused' && (await getActiveInterview(owner, pPause, { type: 'project' })) === null);

  // 09 恢复
  const resumed = await applyInterviewControl({ ownerId: owner, projectId: pPause, action: 'resume_interview', context: pauseCtx });
  const resumeView = await getActiveInterview(owner, pPause, { type: 'project' });
  scenario('09', '恢复后状态为 active 且问题历史保留',
    resumed.status === 'active' && resumeView?.questions.length === 1);

  // 10 结束
  const ended = await applyInterviewControl({ ownerId: owner, projectId: pPause, action: 'end_interview', context: pauseCtx });
  scenario('10', '结束后状态 completed 且素材不删',
    ended.status === 'completed' && (await listIdeaCards(owner, pPause)).length === 1);

  // 11 指定角度
  const focus = classifyMessage('从个人经历的角度继续问');
  scenario('11', '指定追问角度解析为 continue_interview + focusDirection',
    focus.controlAction === 'continue_interview' && focus.focusDirection === '经历', focus.focusDirection);

  // 12 多观点冲突
  const pConflict = await makeProject();
  const conflictCards = await seed(pConflict, ['所有工具都一定会落地', '但我看到的团队买完工具半年后还是回到老流程']);
  const conflictCtx = await buildWritingContext({ ownerId: owner, projectId: pConflict, stage: 'capture' });
  const conflictPayload = reply('counterexample', conflictCards[1].id, '你一方面说一定会落地，另一方面看到半年后回到老流程——这两个判断的边界是什么？');
  const conflictGen = await generateCoachQuestion({ ownerId: owner, ctx: conflictCtx, history: [], config, fetchImpl: fetchOf(conflictPayload) });
  scenario('12', '多观点冲突生成指向反例的问题且来源真实',
    Boolean(conflictGen.question) && conflictGen.question.evidenceRefs[0].id === conflictCards[1].id);

  // 13 个人经历挖掘
  const pExperience = await makeProject();
  const [expCard] = await seed(pExperience, ['所有企业采购 AI 工具都一定会真正落地']);
  const expCtx = await buildWritingContext({ ownerId: owner, projectId: pExperience, stage: 'capture' });
  const expControl = await applyInterviewControl({
    ownerId: owner, projectId: pExperience, action: 'start_interview', context: expCtx, config,
    focusDirection: '经历', fetchImpl: fetchOf(reply('personal_experience', expCard.id, '你第一次遇到这种「买了却没用起来」的情况是在哪家公司？当时谁在做决定？')),
  });
  scenario('13', '指定经历角度：方向写入问题且来源可验证',
    expControl.question?.direction === '经历' && expControl.question.evidenceRefs.some((r) => r.id === expCard.id));

  // 14 案例与证据挖掘
  const pCase = await makeProject();
  const [caseCard] = await seed(pCase, ['所有企业采购 AI 工具都一定会真正落地']);
  const caseCtx = await buildWritingContext({ ownerId: owner, projectId: pCase, stage: 'capture' });
  const caseControl = await applyInterviewControl({
    ownerId: owner, projectId: pCase, action: 'start_interview', context: caseCtx, config,
    focusDirection: '案例', fetchImpl: fetchOf(reply('concrete_case', caseCard.id, '能不能说一个你亲眼见过的采购案例：谁签的字、谁实际用、多久之后停的？')),
  });
  scenario('14', '指定案例角度：gapType 与方向一致',
    caseControl.question?.gapType === 'concrete_case' && caseControl.question.direction === '案例');

  // 15 上下文不足
  const pEmpty = await makeProject('P14.7 空上下文');
  await client.query('update projects set premise=$1, reader=$2 where id=$3', ['', '', pEmpty]);
  const emptyCtx = await buildWritingContext({ ownerId: owner, projectId: pEmpty, stage: 'capture' });
  const emptyResult = await applyInterviewControl({ ownerId: owner, projectId: pEmpty, action: 'start_interview', context: emptyCtx, config: null });
  scenario('15', '上下文不足时承认缺口，不伪造具体问题',
    !emptyResult.question && emptyResult.text.includes('找不到足够具体的缺口'));

  // 16 长对话摘要
  const summary = classifyMessage('总结一下我们已经挖掘出的素材');
  scenario('16', '素材总结识别为控制/任务指令而非观点',
    summary.controlAction === 'summarize_interview' && !summary.shouldCreateIdeaCandidate);

  // 17 跨项目/跨 owner 隔离
  const pIsolation = await makeProject('P14.7 隔离稿');
  const isolated = await getActiveInterview(owner, pIsolation, { type: 'project' });
  const foreign = await getTurnResult(otherOwner, skipTurn1);
  scenario('17', '跨项目无活动采访、跨 owner 读不到轮次结果',
    isolated === null && foreign === null);

  // 18 重复请求
  const beforeReplay = (await listLlmCalls(owner, pSkip, 'coach-question')).length;
  const replay = await applyInterviewControl({
    ownerId: owner, projectId: pSkip, action: 'start_interview', context: skipCtx, config,
    fetchImpl: fetchOf(reply('evidence', skipCard.id, '有没有一条能证明流程没改的内部记录？')), turnId: skipTurn1,
  });
  const afterReplay = (await listLlmCalls(owner, pSkip, 'coach-question')).length;
  scenario('18', '重复 turnId 原样重放且零额外扣费',
    replay.text === asked.text && afterReplay === beforeReplay);

  // 19 模型失败
  const pFail = await makeProject();
  const [failCard] = await seed(pFail, ['所有企业采购 AI 工具都一定会真正落地']);
  const failCtx = await buildWritingContext({ ownerId: owner, projectId: pFail, stage: 'capture' });
  const failMessage = await appendMessage({
    ownerId: owner, projectId: pFail, role: 'user', source: 'user',
    content: '我认为真正的卡点是流程没变',
  });
  const failControl = await applyInterviewControl({
    ownerId: owner, projectId: pFail, action: 'start_interview', context: failCtx, config,
    fetchImpl: failFetch, turnId: crypto.randomUUID(),
  });
  const failMessages = await listMessages(owner, pFail);
  scenario('19', '模型失败：如实降级且原始回答不丢',
    failControl.turnStatus === 'failed' && failControl.text.includes('模型这次没成功')
      && failCard.id.length > 0 && failMessages.some((m) => m.id === failMessage.id));

  // 20 固定真实场景（§22.1）
  const pCore = await makeProject();
  const [coreCard] = await seed(pCore, ['企业采购 AI 工具不等于真正落地，因为员工没有改变工作流程']);
  const coreGood = reply('mechanism', coreCard.id, '你说员工没改流程，能不能讲一个你亲眼见过的团队：谁先改了哪一步，多久之后工具才真正被用起来？');
  const start = await runTurn({
    ownerId: owner, projectId: pCore, text: '再问我一些问题帮助我把这个主题积攒更多素材',
    config, fetchImpl: fetchOf(coreGood),
  });
  let coreView = await getActiveInterview(owner, pCore, { type: 'project' });
  const next = await runTurn({
    ownerId: owner, projectId: pCore, text: '换个问题', config,
    fetchImpl: fetchOf(reply('personal_experience', coreCard.id, '你第一次看到「买了工具却没落地」是在哪家公司？当时是谁在做决定？')),
  });
  const nextView = await getActiveInterview(owner, pCore, { type: 'project' });
  // 换题会改上一问状态，必须用换题后的视图断言核心场景。
  coreView = nextView;
  const coreRefs = coreView?.questions[0]?.evidenceRefs ?? [];
  scenario('20', '固定案例：指令零资产、素材进上下文、问题有真实来源、换题不重复',
    start.intentResult?.controlAction === 'start_interview'
      && start.intentResult.shouldCreateIdeaCandidate === false
      && start.addedIdeas.length === 0
      && coreRefs.some((r) => r.id === coreCard.id)
      && coreView?.questions[0]?.text.includes('员工没改流程')
      && coreView?.questions[0]?.status === 'skipped'
      && nextView?.questions[1]?.gapType === 'personal_experience'
      && nextView?.questions[1]?.sourceKind === 'ai',
    `${coreView?.questions[0]?.gapType} → ${nextView?.questions[1]?.gapType}`);

  // 21 来源白名单（补强：伪造来源必须被门禁拒绝）
  const gate = qualityGate({ candidate: { ...coreGood, evidenceRefs: [{ type: 'idea_card', id: crypto.randomUUID(), excerpt: '伪造' }] }, ctx: await buildWritingContext({ ownerId: owner, projectId: pCore, stage: 'capture' }), history: [] });
  scenario('21', '伪造来源被质量门禁拒绝', !gate.ok && gate.reason.includes('来源'));

  assert(caseIds.length >= 20, '评测场景数量不足 20');
  console.log(`\nRESULT: ${passed} PASS / ${failed} FAIL（${caseIds.length} 场景）`);
  if (failed > 0) process.exitCode = 1;
} catch (error) {
  console.error('FAIL: 评测脚本异常', error);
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
