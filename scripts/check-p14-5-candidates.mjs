/**
 * P14.5 采访回答与素材候选回归（真库，自清理）。
 * 覆盖：回答形成候选但不自动成资产、短回答零候选、纯指令零候选、
 * 来源/问题/session 可追溯、作者确认才落库、拒绝与重复处置、跨 owner 拒绝。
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
const { runTurn } = await import('../lib/agent/orchestrator.ts');
const { addIdeaCard, listIdeaCards } = await import('../lib/repo/conversation.ts');
const { getActiveInterview } = await import('../lib/repo/interview-sessions.ts');
const candidatesRepo = await import('../lib/repo/interview-candidates.ts');
const { applyP13Migrations } = await import('../scripts/p13-migrate.mjs');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const other = crypto.randomUUID();
const project = crypto.randomUUID();

try {
  await client.connect();
  await applyP13Migrations(client);
  for (const o of [owner, other]) await client.query('insert into users (id, created_at) values ($1, now())', [o]);
  await client.query(
    'insert into projects (id, owner_id, title, premise, reader, promise, model_type, framework_name, framework_parts, boundary, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
    [project, owner, 'P14.5 候选', '所有团队都一定会改变流程', '编辑', '补经历', '方法', '恢复术', JSON.stringify(['经历']), '不编造'],
  );
  await addIdeaCard({
    ownerId: owner, projectId: project, tag: 'mechanism',
    content: '所有团队都一定会因为工具采购而改变流程', source: 'user', sourceRef: 'p14-5-seed',
  });

  // 启动采访
  const start = await runTurn({ ownerId: owner, projectId: project, text: '再问我一些问题帮助我把这个主题积攒更多素材', config: null });
  assert(start.interviewSessionId, '采访 session 已启动');
  const before = await listIdeaCards(owner, project);
  const beforeCount = before.length;

  // 纯控制不产生候选
  await runTurn({ ownerId: owner, projectId: project, text: '换个问题', config: null });
  let pending = await candidatesRepo.listInterviewCandidates(owner, project, 'pending');
  assert(pending.length === 0, '换题不产生素材候选');

  // 短回答不产生候选，也不污染资产
  const shortTurn = await runTurn({ ownerId: owner, projectId: project, text: '对', config: null });
  pending = await candidatesRepo.listInterviewCandidates(owner, project, 'pending');
  assert(pending.length === 0 && shortTurn.addedIdeas.length === 0, '短回答零候选、零资产');
  ok('纯指令与短回答：零资产候选');

  // 正式回答：候选落库，资产不自动增加
  const viewBefore = await getActiveInterview(owner, project, { type: 'project' });
  const currentQuestionId = viewBefore.session.currentQuestionId;
  const answer = await runTurn({
    ownerId: owner, projectId: project,
    text: '我见过一家印刷厂，采购后三个月只有两名工人真的在用，因为排版步骤还是要回到旧的表格',
    config: null,
  });
  pending = await candidatesRepo.listInterviewCandidates(owner, project, 'pending');
  const afterCards = await listIdeaCards(owner, project);
  assert(pending.length === 1, '采访回答应落一条候选');
  assert(afterCards.length === beforeCount && answer.addedIdeas.length === 0, '回答未经确认不得自动成为思想资产');
  const candidate = pending[0];
  assert(candidate.sourceMessageId === answer.messages[0].id, '候选可回到原始回答 message id');
  assert(candidate.questionId === currentQuestionId, '候选绑定提问时的当前问题');
  assert(candidate.sessionId === start.interviewSessionId, '候选绑定采访 session');
  assert(candidate.extractionVersion === 'p14.5-deterministic-v1', '记录提取版本');
  ok('回答处理：形成可追溯候选，不自动污染思想资产');

  const viewAfter = await getActiveInterview(owner, project, { type: 'project' });
  assert(viewAfter.questions.some((q) => q.id === currentQuestionId && q.status === 'answered'), '当前问题标记为 answered');
  ok('问题状态：回答后从 asked 变为 answered');

  // 作者确认才落库
  const decided = await candidatesRepo.decideInterviewCandidate({
    ownerId: owner, candidateId: candidate.id, decision: 'confirmed',
  });
  assert(decided?.cardId, '确认后应生成思想卡');
  const card = (await listIdeaCards(owner, project)).find((c) => c.id === decided.cardId);
  assert(card && card.source === 'confirmed' && card.status === 'confirmed', '确认卡来源与状态正确');
  assert(card.confirmedRef === candidate.sourceMessageId, '确认卡指回原始回答');
  assert(await candidatesRepo.decideInterviewCandidate({ ownerId: owner, candidateId: candidate.id, decision: 'confirmed' }) === null,
    '重复确认幂等，不再落第二张卡');
  ok('作者确认：才落 confirmed 卡，重复处置幂等');

  // 拒绝路径：只改状态，原始回答保留
  const second = await candidatesRepo.createInterviewCandidate({
    ownerId: owner, projectId: project, sourceMessageId: answer.messages[0].id,
    quote: '另外一家公司完全没有变化', objectType: 'counter',
  });
  assert(second, '第二条候选可创建（不同 quote）');
  const rejected = await candidatesRepo.decideInterviewCandidate({ ownerId: owner, candidateId: second.id, decision: 'rejected' });
  assert(rejected?.candidate.status === 'rejected' && rejected.cardId === null, '拒绝不落资产');
  const rawAnswer = await client.query('select content from messages where id=$1', [candidate.sourceMessageId]);
  assert(rawAnswer.rows[0].content.includes('印刷厂'), '原始回答未被改写');
  ok('拒绝与原文保护：候选状态变化，原始回答不变');

  // 跨 owner 拒绝
  let crossOwner = false;
  try { await candidatesRepo.listInterviewCandidates(other, project, 'pending'); } catch { crossOwner = true; }
  assert(crossOwner, '跨 owner 读取候选应拒绝');
  let crossDecide = false;
  try { await candidatesRepo.decideInterviewCandidate({ ownerId: other, candidateId: candidate.id, decision: 'confirmed' }); } catch { crossDecide = true; }
  assert(crossDecide, '跨 owner 处置候选应拒绝');
  ok('隔离：跨 owner 读写候选全部拒绝');

  console.log(`\nRESULT: ${passed} PASS / ${failed} FAIL`);
  if (failed > 0) process.exitCode = 1;
} catch (error) {
  console.error('FAIL: 回归脚本异常', error);
  process.exitCode = 1;
} finally {
  for (const table of ['interview_material_candidates','interview_questions','interview_sessions','message_intents','idea_cards','agent_tasks','coach_questions','writing_context_snapshots','agent_handoffs','llm_calls','messages','projects']) {
    await client.query(`delete from ${table} where owner_id=$1`, [owner]).catch(() => undefined);
  }
  await client.query('delete from users where id=$1', [owner]).catch(() => undefined);
  await client.query('delete from users where id=$1', [other]).catch(() => undefined);
  await client.end();
}
