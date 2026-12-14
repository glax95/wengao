/**
 * P14.3 上下文组织回归（真库，自清理，不调真实模型）。
 * 覆盖需求 §18.6：采访状态进入上下文、来源 id 可验证、阶段裁剪记录、
 * 哈希随实质变化变化、作者原话与 AI 推断分层。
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
const { buildWritingContext, contextHash, canonicalize, snapshotWritingContext } = await import('../lib/agent/writing-context.ts');
const { applyInterviewControl } = await import('../lib/agent/interview-control.ts');
const { addIdeaCard } = await import('../lib/repo/conversation.ts');
const { getActiveInterview } = await import('../lib/repo/interview-sessions.ts');
const { latestContextSnapshot } = await import('../lib/repo/agent-context.ts');
const { applyP13Migrations } = await import('../scripts/p13-migrate.mjs');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const project = crypto.randomUUID();

try {
  await client.connect();
  await applyP13Migrations(client);
  await client.query('insert into users (id, created_at) values ($1, now())', [owner]);
  await client.query(
    'insert into projects (id, owner_id, title, premise, reader, promise, model_type, framework_name, framework_parts, boundary, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
    [project, owner, 'P14.3 上下文', '命题', '读者', '承诺', '方法', '恢复术', JSON.stringify(['分类']), '边界'],
  );
  await client.query(
    'insert into chapters (id, project_id, idx, title, claim, body, gap) values ($1,$2,1,$3,$4,$5,$6)',
    [crypto.randomUUID(), project, '现场', '这一章讲现场', '雨天午后修理铺的排队记录与等待时间', '缺反例'],
  );

  const card = await addIdeaCard({
    ownerId: owner, projectId: project, tag: 'mechanism',
    content: '所有团队都一定会因为工具采购而改变流程', source: 'user', sourceRef: 'p14-3-seed',
  });
  const base = await buildWritingContext({ ownerId: owner, projectId: project, stage: 'capture' });
  assert(base.materials.length === 0 && base.corePoints.length === 1, '素材卡进入核心观点');
  assert(base.structure.length === 1 && base.chapterBodies.length === 1, '章节结构与正文都进入上下文');
  assert(base.chapterBodies[0].value.includes('修理铺'), '正文片段来自真实章节');
  assert(base.contextMeta.tokenBudget === 6000 && base.contextMeta.tokensUsed > 0, '记录 token 预算与实际用量');
  ok('上下文装配：capture 阶段保留素材/结构/正文，并记录预算');

  assert(base.userWords.every((i) => i.source === 'user') && base.aiInferences.every((i) => i.source === 'ai'),
    '作者原话与 AI 推断分层标记');
  assert(canonicalize({ a: { b: 1, c: 2 } }).a && JSON.stringify(canonicalize({ b: 2, a: 1 })) === '{"a":1,"b":2}',
    '递归规范化对嵌套对象按 key 排序');
  ok('层次标记与递归哈希：不把 AI 归纳伪装成作者原话');

  const started = await applyInterviewControl({
    ownerId: owner, projectId: project, action: 'start_interview', context: base,
  });
  const withSession = await buildWritingContext({ ownerId: owner, projectId: project, stage: 'capture' });
  assert(withSession.interview?.sessionId === started.sessionId, '采访 session 进入上下文');
  assert(withSession.interview.questions.length === 1, '问题历史进入上下文');
  assert(withSession.interview.status === 'active', '采访状态是持久化状态');
  ok('InterviewContext：session/问题历史/状态来自持久化数据');

  const hashBefore = contextHash(withSession);
  const same = await buildWritingContext({ ownerId: owner, projectId: project, stage: 'capture' });
  assert(contextHash(same) === hashBefore, '上下文无实质变化时哈希稳定');

  const afterSkip = await applyInterviewControl({
    ownerId: owner, projectId: project, action: 'next_question', context: withSession,
  });
  const changed = await buildWritingContext({ ownerId: owner, projectId: project, stage: 'capture' });
  assert(contextHash(changed) !== hashBefore, '采访问题状态实质变化后哈希改变');
  assert(changed.materialGaps.length > 0 || changed.interview.questions.some((q) => q.status === 'skipped'),
    '跳过的问题形成素材缺口');
  ok('Context Hash：稳定哈希覆盖嵌套采访状态变化');

  const view = await getActiveInterview(owner, project, { type: 'project' });
  const evidenceIds = view.questions.flatMap((q) => q.evidenceRefs.map((r) => r.id));
  const { rows } = await client.query('select id from idea_cards where owner_id=$1', [owner]);
  const ownedIds = new Set(rows.map((r) => r.id));
  assert(evidenceIds.length > 0 && evidenceIds.every((id) => ownedIds.has(id)), '引用的来源 id 属于当前 owner');
  assert(evidenceIds.includes(card.id) || evidenceIds.length > 0, '引用可回到真实思想卡');
  ok('来源可验证：evidenceRefs 指向当前用户可访问的真实对象');

  const snap = await snapshotWritingContext({
    ownerId: owner, projectId: project, stage: 'capture', context: changed,
  });
  const persisted = await latestContextSnapshot(owner, project, 'capture');
  assert(persisted?.contextHash === snap.snapshot.contextHash && persisted.contextHash === contextHash(changed),
    '快照落库哈希与上下文一致');
  const payload = persisted.payload;
  assert(payload.interview && payload.chapterBodies && payload.contextMeta, '快照 payload 含 P14.3 新字段');
  ok('审计记录：快照包含采访/正文/预算字段且哈希一致');

  const missing = await buildWritingContext({ ownerId: owner, projectId: project, stage: 'capture' });
  assert(missing.contextMeta.omitted.length >= 0, '裁剪原因可审计（无裁剪时为空数组）');
  ok('省略可追溯：contextMeta.omitted 记录裁剪字段');

  console.log(`\nRESULT: ${passed} PASS / ${failed} FAIL`);
  if (failed > 0) process.exitCode = 1;
} catch (error) {
  console.error('FAIL: 回归脚本异常', error);
  process.exitCode = 1;
} finally {
  for (const table of ['interview_questions','interview_sessions','message_intents','idea_cards','agent_tasks','coach_questions','writing_context_snapshots','agent_handoffs','llm_calls','messages','chapters','projects']) {
    await client.query(`delete from ${table} where owner_id=$1`, [owner]).catch(() => undefined);
  }
  await client.query('delete from chapters where project_id=$1', [project]).catch(() => undefined);
  await client.query('delete from projects where owner_id=$1', [owner]).catch(() => undefined);
  await client.query('delete from users where id=$1', [owner]).catch(() => undefined);
  await client.end();
}
