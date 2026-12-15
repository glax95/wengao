/**
 * P16 阶段 4-6 回归：主题采访、素材候选确认、分层写作上下文与显式写作任务。
 *
 * 覆盖：Topic scope 采访、候选回链 Topic/消息/问题/Session、
 * 作者确认才成思想资产、采访小结分层、写作上下文四层隔离、显式创建写作任务。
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
const { runTurn } = await import('../lib/agent/orchestrator.ts');
const { buildWritingContext } = await import('../lib/agent/writing-context.ts');
const { getActiveInterview } = await import('../lib/repo/interview-sessions.ts');
const {
  listInterviewCandidates, decideInterviewCandidate,
} = await import('../lib/repo/interview-candidates.ts');
const { generateTopicInterviewSummary } = await import('../lib/p16/topic-interview-summary.ts');
const { createProject } = await import('../lib/repo/writing.ts');
const { createTopic, updateTopic } = await import('../lib/repo/topics.ts');
const { deriveTaskFromTopic, listTopicTasks } = await import('../lib/repo/topic-tasks.ts');
const { applyP13Migrations } = await import('../scripts/p13-migrate.mjs');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();

try {
  await client.connect();
  await applyP13Migrations(client);
  await client.query('insert into users (id, created_at) values ($1, now())', [owner]);
  const project = await createProject(owner, { title: 'P16 主题采访稿' });
  const topic = await createTopic(owner, {
    rawInput: '续费不是因为功能多，而是因为交付责任清楚',
    title: '确定性交付',
  });
  await updateTopic(owner, topic.id, {
    coreQuestion: '客户为什么愿意为确定性付费？',
    coreAngle: '从交付责任解释续费',
    evidenceGaps: ['缺少客户原话', '缺少反例'],
    confirmFields: ['coreAngle'],
  });
  const scope = { type: 'topic', id: topic.id };

  /* ---------- 1. 从 Topic scope 开始采访并回答 ---------- */
  const started = await runTurn({
    ownerId: owner, projectId: project.id, config: null,
    text: '再问我一些问题，帮我把这个选题的素材补足',
    interviewScope: scope,
  });
  assert(started.interviewSessionId, '主题 scope 应创建采访 session');
  const activeBefore = await getActiveInterview(owner, project.id, scope);
  assert(activeBefore?.session.scopeType === 'topic' && activeBefore.session.scopeId === topic.id, 'session 必须记录 topic scope');
  const firstQuestionId = activeBefore.session.currentQuestionId;
  const boundedTopic = await client.query('select scope_project_id from topics where id=$1', [topic.id]);
  assert(boundedTopic.rows[0]?.scope_project_id === project.id, '首次主题采访应绑定选题归属');

  const answerA = '我见过一家印刷厂，采购后三个月只有两名工人真的在用，因为排版步骤还是要回到旧表格。';
  const answerB = '反例也有：有一家公司把旧表格彻底废掉，流程反而更快，因为负责人亲自盯了两周。';
  await runTurn({ ownerId: owner, projectId: project.id, config: null, text: answerA, interviewScope: scope });
  await runTurn({ ownerId: owner, projectId: project.id, config: null, text: answerB, interviewScope: scope });

  let candidates = await listInterviewCandidates(owner, project.id, 'all', topic.id);
  assert(candidates.length >= 2, '两次回答应形成至少两条候选');
  assert(candidates.every((c) => c.topicId === topic.id && c.sessionId === started.interviewSessionId), '候选必须回链 Topic 与 Session');
  assert(candidates.every((c) => Boolean(c.materialKind) && Boolean(c.questionId)), '候选必须带素材类型与问题 id');
  const answerMessages = await client.query(
    `select id, content from messages where owner_id=$1 and project_id=$2 and role='user' and source='user' and content in ($3,$4)`,
    [owner, project.id, answerA, answerB],
  );
  assert(answerMessages.rows.length === 2 && candidates.every((c) => answerMessages.rows.some((r) => r.id === c.sourceMessageId)), '候选必须可回到原始回答消息');
  ok('主题采访：scope 启动、候选回链 Topic/问题/Session/原话');

  /* ---------- 2. 作者确认才成为思想资产 ---------- */
  const target = candidates.find((c) => c.quote.includes('印刷厂')) ?? candidates[0];
  const decided = await decideInterviewCandidate({
    ownerId: owner,
    candidateId: target.id,
    decision: 'confirmed',
    content: '客户续费的确定性来自交付责任清楚，而不是功能数量。',
  });
  assert(decided?.cardId, '作者确认后应生成思想卡');
  const card = await client.query('select source_ref, supports, confirmed_ref from idea_cards where id=$1', [decided.cardId]);
  const sourceRef = String(card.rows[0]?.source_ref ?? '');
  assert(sourceRef.includes(`topic:${topic.id}`) && sourceRef.includes(`message:${target.sourceMessageId}`) && sourceRef.includes(`session:${target.sessionId}`), '确认卡必须保留完整来源链路');
  assert(card.rows[0]?.supports === topic.id, '确认卡必须关联 Topic');
  assert(card.rows[0]?.confirmed_ref === target.sourceMessageId, '确认卡仍指回原始回答');
  ok('素材确认：只有作者确认才落资产，且不丢来源链路');

  /* ---------- 3. 采访小结分层 ---------- */
  const summary = await generateTopicInterviewSummary({
    ownerId: owner,
    projectId: project.id,
    topicId: topic.id,
    requestKey: `p16-summary-${crypto.randomUUID()}`,
  });
  const payload = summary.payloadJson;
  assert(payload.authorQuotes.length >= 2, '小结必须保留作者原话层');
  assert(payload.confirmedMaterials.length === 1, '小结只把作者确认素材列入已确认层');
  assert(payload.pendingCandidates.length >= 1, '未确认候选必须单独分层');
  assert(payload.openGaps.includes('缺少反例'), '小结必须保留选题证据缺口');
  assert(summary.modelStatus === 'rule' && String(payload.honestNote).includes('不等于作者认可'), '小结必须如实标注为规则派生');
  ok('采访小结：原话/已确认/未确认/外部待核验/缺口分层');

  /* ---------- 4. 写作上下文四层隔离 ---------- */
  const context = await buildWritingContext({
    ownerId: owner,
    projectId: project.id,
    stage: 'capture',
    interview: { scope },
  });
  assert(context.interviewConfirmedMaterials.length === 1, '写作上下文应含已确认素材');
  assert(context.interviewRawAnswers.length >= 2, '写作上下文应含作者原始回答');
  assert(context.interviewPendingMaterials.length >= 1, '写作上下文应单列未确认候选');
  assert(!context.interviewPendingMaterials.some((i) => i.source === 'confirmed'), '未确认层不得混入已确认来源');
  assert(context.interviewSummary?.version === summary.version, '写作上下文应带入最新采访小结');
  assert(firstQuestionId && context.topic?.coreQuestion === '客户为什么愿意为确定性付费？', '上下文应保留 Topic 核心问题');
  ok('写作上下文：四层素材按来源隔离，不把 AI 提炼写成作者观点');

  /* ---------- 5. 写作任务必须显式创建 ---------- */
  const beforeTasks = await listTopicTasks(owner, topic.id);
  assert(beforeTasks.length === 0, '采访结束不得自动创建写作任务');
  const created = await deriveTaskFromTopic(owner, topic.id, {
    projectId: project.id,
    title: '确定性交付 · 写作任务',
    contentForm: 'long_form',
    primaryPurpose: 'share',
    channelFamily: 'general',
  });
  const afterTasks = await listTopicTasks(owner, topic.id);
  assert(afterTasks.length === 1 && afterTasks[0].output.id === created.output.id, '作者显式创建后才出现写作任务');
  ok('创作衔接：不自动建任务，显式创建后关联 Topic');

  console.log(`\n[P16-INTERVIEW] ${passed} PASS / ${failed} FAIL`);
} catch (error) {
  console.error('[P16-INTERVIEW] 中断：', error instanceof Error ? error.message : String(error));
} finally {
  await client.end();
  if (failed > 0) process.exitCode = 1;
}
