/**
 * P14.2 采访状态机回归（真库，自清理，不调真实模型）。
 * 覆盖需求 §17.7–17.8：启动、换题不重复、暂停/恢复、结束保留、
 * 项目隔离、混合消息在聊天框内登记追问。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
const secret = envText.match(/^SESSION_SECRET=(.*)$/m)?.[1]?.trim();
if (secret) process.env.SESSION_SECRET = secret;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const repo = await import('../lib/repo/interview-sessions.ts');
const { applyInterviewControl } = await import('../lib/agent/interview-control.ts');
const { buildWritingContext } = await import('../lib/agent/writing-context.ts');
const { addIdeaCard } = await import('../lib/repo/conversation.ts');
const { runTurn } = await import('../lib/agent/orchestrator.ts');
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
const otherProject = crypto.randomUUID();

async function insertProject(id, ownerId, title) {
  await client.query(
    'insert into projects (id, owner_id, title, premise, reader, promise, model_type, framework_name, framework_parts, boundary, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
    [id, ownerId, title, '命题', '读者', '承诺', '方法', '恢复术', JSON.stringify(['分类']), '边界'],
  );
}

try {
  await client.connect();
  await applyP13Migrations(client);
  for (const o of [owner, other]) await client.query('insert into users (id, created_at) values ($1, now())', [o]);
  await insertProject(project, owner, 'P14.2 采访');
  await insertProject(otherProject, owner, '另一个项目');

  // 真实前序素材：带绝对化措辞与观点，保证上下文候选非空且引用可验证。
  const card1 = await addIdeaCard({
    ownerId: owner, projectId: project, tag: 'mechanism',
    content: '所有企业采购 AI 工具都一定会真正落地', source: 'user', sourceRef: 'seed-1',
  });
  const card2 = await addIdeaCard({
    ownerId: owner, projectId: project, tag: 'experience',
    content: '所以本质上流程没有改变是主要原因', source: 'user', sourceRef: 'seed-2',
  });
  await addIdeaCard({
    ownerId: owner, projectId: project, tag: 'mechanism',
    content: '因为工具被采购进来，所以团队效率提升十分明显，这证明整个流程已经彻底改变',
    source: 'user', sourceRef: 'seed-3',
  });
  await addIdeaCard({
    ownerId: owner, projectId: project, tag: 'evidence',
    content: '外部资料对这个判断提出质疑', source: 'knowledge',
    counter: '也有团队完全没有发生任何变化', sourceRef: 'seed-4',
  });
  const context = await buildWritingContext({ ownerId: owner, projectId: project, stage: 'capture' });

  // 1) 启动：默认 active，问题带真实来源
  const startedControl = await applyInterviewControl({
    ownerId: owner, projectId: project, action: 'start_interview', context,
  });
  const started = await repo.getActiveInterview(owner, project, { type: 'project' });
  assert(started?.session.id === startedControl.sessionId && started.session.status === 'active', '启动后应为 active');
  assert(started.questions.length === 1, '启动应问一个问题（一次一问）');
  const first = started.questions[0];
  assert(first.evidenceRefs.length > 0, '问题必须有真实来源引用');
  const cardRows = await client.query('select id from idea_cards where owner_id=$1 and project_id=$2', [owner, project]);
  const cardIds = new Set(cardRows.rows.map((r) => r.id));
  assert(cardIds.has(card1.id) && cardIds.has(card2.id), '测试素材已落库');
  assert(first.evidenceRefs.every((r) => cardIds.has(r.id)), '来源引用必须指向当前项目的真实素材');
  ok('启动采访：active 状态 + 单问题 + 可验证来源');

  // 2) 重复启动幂等：不新建 session、不重复问题
  const again = await repo.startInterview({ ownerId: owner, projectId: project });
  assert(again.created === false && again.view.session.id === started.session.id, '重复启动复用同一 session');
  assert(again.view.questions.length === 1, '重复启动不应重复生成问题');
  ok('重复启动幂等：同一 session、同一问题历史');

  // 3) 换题：上一题 skipped，新问题不重复
  const afterNext = await applyInterviewControl({
    ownerId: owner, projectId: project, action: 'next_question', context,
  });
  const view1 = await repo.getInterviewById(owner, project, afterNext.sessionId);
  assert(view1.questions[0].status === 'skipped', '上一题应标记为 skipped');
  assert(view1.questions.length === 2, '换题后应新增一题');
  assert(view1.questions[1].questionKey !== view1.questions[0].questionKey, '新问题不得重复上一题');
  ok('换个问题：标记跳过并切换到未覆盖方向');

  const afterNext2 = await applyInterviewControl({
    ownerId: owner, projectId: project, action: 'next_question', context,
  });
  const view2 = await repo.getInterviewById(owner, project, afterNext2.sessionId);
  const keys = view2.questions.map((q) => q.questionKey);
  assert(new Set(keys).size === keys.length, '连续换题不得生成重复问题');
  assert(view2.questions.filter((q) => q.status === 'skipped').length === 2, '两题都应记录为 skipped');
  ok('连续换题：问题键不重复、跳过历史完整保留');

  // 4) 暂停/恢复：状态变化但问题历史保留
  const paused = await repo.pauseInterview(owner, project, started.session.id);
  assert(paused.session.status === 'paused', '暂停应落 paused');
  const resumed = await repo.resumeInterview(owner, project, started.session.id);
  assert(resumed.session.status === 'active' && resumed.questions.length === keys.length, '恢复后问题历史不丢');
  ok('暂停/恢复：状态可迁移，历史不丢');

  // 5) 重复暂停幂等 + 非法迁移拒绝
  const pausedFirst = await repo.pauseInterview(owner, project, started.session.id);
  const pausedAgain = await repo.pauseInterview(owner, project, started.session.id);
  assert(pausedAgain.session.version === pausedFirst.session.version, '重复暂停不应产生新版本');
  let rejected = false;
  try { await repo.pauseInterview(owner, project, started.session.id); } catch { rejected = true; }
  assert(!rejected, '已暂停时重复暂停应幂等返回，不抛错');
  ok('重复控制幂等：不产生重复状态记录');

  // 6) 聊天框控制指令真正作用于 session
  const cardsBefore = (await client.query('select count(*)::int n from idea_cards where owner_id=$1', [owner])).rows[0].n;
  const turnPause = await runTurn({ ownerId: owner, projectId: project, text: '先到这里', config: null });
  assert(turnPause.interviewStatus === 'paused', '聊天里的「先到这里」应暂停 session');
  const turnResume = await runTurn({ ownerId: owner, projectId: project, text: '继续刚才的采访', config: null });
  assert(turnResume.interviewStatus === 'active', '聊天里的恢复指令应恢复 session');
  const cardsAfter = (await client.query('select count(*)::int n from idea_cards where owner_id=$1', [owner])).rows[0].n;
  assert(cardsAfter === cardsBefore, '控制指令不产生素材卡');
  ok('聊天框控制：暂停/恢复经 runTurn 落到 session，零资产');

  // 7) 混合消息：内容成卡 + 追问登记进 session，不新建 session
  const mixed = await runTurn({
    ownerId: owner, projectId: project,
    text: '我认为企业真正的问题是员工没有改变工作流程，你再问我一个案例方面的问题',
    config: null,
  });
  const view3 = await repo.getActiveInterview(owner, project, { type: 'project' });
  assert(mixed.addedIdeas.length === 1, '混合消息只落一张内容卡');
  assert(view3.questions.length === keys.length + 1, '混合消息追问登记为当前采访问题');
  assert(view3.session.id === started.session.id, '混合消息不新建 session');
  const registered = view3.questions.at(-1);
  assert(registered.evidenceRefs.length > 0 && registered.evidenceRefs[0].id === mixed.messages[0].id,
    '混合追问应追溯到本轮用户消息');
  ok('混合消息：内容成卡、追问登记、session 复用');

  // 8) 结束：保留素材与缺口，不删除历史
  const ended = await repo.endInterview(owner, project, started.session.id);
  assert(ended.session.status === 'completed' && ended.questions.length === keys.length + 1, '结束不删历史');
  const summary = await repo.interviewSummary(owner, project, started.session.id);
  assert(summary.skipped === 2 && summary.asked === keys.length + 1, '总结统计来自真实问题状态');
  const activeAfterEnd = await repo.getActiveInterview(owner, project, { type: 'project' });
  assert(activeAfterEnd === null, '结束后不再有 active session');
  ok('结束采访：completed + 总结可查看 + 问题/素材保留');

  // 9) 项目隔离与跨 owner 拒绝
  const otherScope = await repo.getActiveInterview(owner, otherProject, { type: 'project' });
  assert(otherScope === null, '另一个项目不得看到本项目的采访');
  let crossOwner = false;
  try { await repo.getInterviewById(other, project, started.session.id); } catch { crossOwner = true; }
  assert(crossOwner, '跨 owner 读取采访应被拒绝');
  ok('隔离：跨项目不可见、跨 owner 拒绝');

  console.log(`\nRESULT: ${passed} PASS / ${failed} FAIL`);
  if (failed > 0) process.exitCode = 1;
} catch (error) {
  console.error('FAIL: 回归脚本异常', error);
  process.exitCode = 1;
} finally {
  for (const table of ['interview_questions','interview_sessions','message_intents','idea_cards','agent_tasks','coach_questions','writing_context_snapshots','agent_handoffs','llm_calls','messages','projects']) {
    await client.query(`delete from ${table} where owner_id=$1`, [owner]).catch(() => undefined);
  }
  await client.query('delete from users where id=$1', [owner]).catch(() => undefined);
  await client.query('delete from users where id=$1', [other]).catch(() => undefined);
  await client.end();
}
