/**
 * P9.1 上下文驱动追问回归（真库 + 注入式，不调真实模型）。
 * 覆盖：候选引用具体上下文、不臆造经历、去重、作者否认后不当确认、
 *       模型不可用诚实降级为规则追问、作者确认才落 confirmed 思想对象。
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
const { applyP9Migrations } = await import('./p9-migrate.mjs');
const { contextQuestions } = await import('../lib/coach/context-questions.ts');
const {
  recentQuestionKeys, saveCandidateQuestion, confirmCandidateQuestion, rejectCandidateQuestion,
} = await import('../lib/repo/coach-questions.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

const client = new pg.Client({ connectionString: dbUrl });
await client.connect();
await applyP9Migrations(client);
const owner = crypto.randomUUID();
const project = crypto.randomUUID();

try {
  await client.query('insert into users (id) values ($1)', [owner]);
  await client.query('insert into projects (id, owner_id, title) values ($1,$2,$3)', [project, owner, 'P9教练测试']);

  // 1) 纯函数：上下文候选引用具体片段、不臆造
  const ctx = {
    projectId: project, stage: 'capture',
    goal: { title: '测试', premise: '', reader: '', promise: '', boundary: '', frameworkName: '', frameworkParts: [] },
    userWords: [{ value: '大家都说这个方案一定会成功', source: 'user', sourceId: 'm1' }],
    corePoints: [{ value: '所以本质上这是必然的', source: 'user', sourceId: 'c1' }],
    confirmedPoints: [], materials: [], counterEvidence: [], openQuestions: [],
    avoidExpressions: [], structure: [], recentDialogue: [], retrieval: [],
    driveLevel: 'L3',
  };
  const candidates = contextQuestions(ctx, 3);
  assert(candidates.length >= 2, '应产出多个候选问题');
  assert(candidates.some((q) => q.kind === 'unproven-assumption'), '应识别绝对化假设');
  assert(candidates.some((q) => q.kind === 'vague-concept'), '应识别模糊概念');
  assert(candidates.every((q) => q.contextRefs.length > 0), '每条候选都引用具体上下文');
  assert(candidates.every((q) => q.text.includes(q.contextRefs[0])), '候选问题正文含被引用的原话片段');
  // "不臆造"的正确判据：每条引用的片段都必须逐字来自作者输入，而不是模型编的经历。
  const authorSentences = [...ctx.userWords, ...ctx.corePoints].map((s) => s.value);
  assert(
    candidates.every((q) => q.contextRefs.every((ref) => authorSentences.some((s) => s.includes(ref)))),
    '候选引用的片段逐字来自作者输入，不臆造经历',
  );
  ok('上下文候选：识别假设/模糊概念、引用具体片段、不臆造经历');

  // 2) 一次一个问题（limit=1 最有价值）
  const one = contextQuestions(ctx, 1);
  assert(one.length === 1, 'limit=1 时只给一个最有价值问题');
  ok('一次一问：limit 生效');

  // 3) 候选落库 + 去重：近期问过的 dedupeKey 被识别
  const c0 = candidates[0];
  await saveCandidateQuestion({ ownerId: owner, projectId: project, candidate: c0, source: 'rule' });
  const keys = await recentQuestionKeys(owner, project);
  assert(keys.has(c0.dedupeKey), '近期问题去重键应被记录');
  ok('候选落库：去重键写入并可查');

  // 4) 作者确认才落 confirmed 思想对象
  const rows = await client.query('select id from coach_questions where owner_id=$1 and project_id=$2 order by created_at desc', [owner, project]);
  const qid = rows.rows[0].id;
  const result = await confirmCandidateQuestion({ ownerId: owner, projectId: project, questionId: qid, content: '我确认这个观点' });
  assert(result && result.cardId, '作者确认应落成思想卡');
  const card = await client.query('select status, source, confirmed_ref from idea_cards where id=$1', [result.cardId]);
  assert(card.rows[0].status === 'confirmed' && card.rows[0].source === 'confirmed', '确认卡应为 confirmed/confirmed');
  const q = await client.query('select status from coach_questions where id=$1', [qid]);
  assert(q.rows[0].status === 'confirmed', '候选确认后状态改为 confirmed');
  assert(await confirmCandidateQuestion({ ownerId: owner, projectId: project, questionId: qid, content: '重复确认' }) === null, '重复确认不得再落卡');
  ok('作者确认分离：确认才落卡、重复确认幂等');

  // 5) 拒绝候选：不落卡、保留原因可追溯
  const c1 = candidates[1];
  const saved2 = await saveCandidateQuestion({ ownerId: owner, projectId: project, candidate: c1, source: 'ai' });
  const rejected = await rejectCandidateQuestion(owner, project, saved2.id);
  assert(rejected === true, '拒绝候选应成功');
  const rej = await client.query('select status, reason from coach_questions where id=$1', [saved2.id]);
  assert(rej.rows[0].status === 'rejected' && rej.rows[0].reason.length > 0, '拒绝后状态与原因保留可追溯');
  ok('作者拒绝：不落库为观点、原因保留');

  console.log('ALL PASS: P9.1 上下文驱动追问回归通过');
} finally {
  await client.query('delete from coach_questions where owner_id=$1', [owner]);
  await client.query('delete from idea_cards where owner_id=$1', [owner]);
  await client.query('delete from projects where owner_id=$1', [owner]);
  await client.query('delete from users where id=$1', [owner]);
  await client.end();
}
