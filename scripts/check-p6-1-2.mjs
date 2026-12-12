/**
 * P6.1-2 上下文专项回归：真实仓储 / 真实编排 / 注入 fetch 抓 body。
 * 覆盖：递归哈希、统一上下文进入起草 Prompt、确认关联、未决问题保留、
 * resume 读本轮之前快照并持久化历史阶段。真实模型未配置，不宣称 AI 体验通过。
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
const {
  buildWritingContext, contextHash, canonicalize,
} = await import('../lib/agent/writing-context.ts');
const { appendMessage, addIdeaCard, ensureProjectRevision, setDriveLevel } = await import('../lib/repo/conversation.ts');
const { latestContextSnapshot, saveContextSnapshot } = await import('../lib/repo/agent-context.ts');
const { runTurn } = await import('../lib/agent/orchestrator.ts');
const { buildDraftPrompt } = await import('../lib/agent/handlers.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const project = crypto.randomUUID();
const chapterId = crypto.randomUUID();

try {
  await client.connect();
  await client.query('insert into users (id, created_at) values ($1, now())', [owner]);
  await client.query(
    'insert into projects (id,owner_id,title,premise,reader,promise,model_type,framework_name,framework_parts,boundary,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
    [project, owner, 'P6.1 上下文测试稿', '先问现象再换零件', '维修铺老板', '少返工', '方法', '现场诊断', JSON.stringify(['问现象', '查零件']), '小城样本'],
  );
  await client.query(
    'insert into chapters (id,project_id,idx,title,claim,body,gap,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,now(),now())',
    [chapterId, project, 1, '第一章 先问现象', '别急着换零件', '正文', '缺边界'],
  );
  await setDriveLevel(owner, project, 'L3');

  // 1) 哈希：嵌套异值改变摘要，键序变化不改变摘要（旧实现会把嵌套字段过滤掉）。
  const ctx0 = await buildWritingContext({ ownerId: owner, projectId: project, stage: 'draft' });
  const base = contextHash(ctx0);
  const changed = structuredClone(ctx0);
  changed.goal.frameworkParts.push('新增部件');
  assert(contextHash(changed) !== base, '嵌套字段异值必须改变 contextHash');
  const reordered = structuredClone(ctx0);
  reordered.goal = Object.fromEntries(Object.entries(reordered.goal).reverse());
  if (reordered.corePoints[0]) {
    reordered.corePoints[0] = Object.fromEntries(Object.entries(reordered.corePoints[0]).reverse());
  }
  assert(contextHash(reordered) === base, '键序变化不应改变 contextHash');
  assert(JSON.stringify(canonicalize({ b: 1, a: { d: 2, c: 3 } })) === '{"a":{"c":3,"d":2},"b":1}', '递归规范化应排序每一层');
  ok('contextHash：嵌套异值改变、键序变化稳定');

  // 2) 确认关联到具体追问，历史确认不再吞掉后续未决问题。
  const question1 = await appendMessage({
    ownerId: owner, projectId: project, role: 'agent', source: 'ai',
    content: '你刚说的现场细节，能确认这是亲眼见到的吗？',
  });
  await appendMessage({ ownerId: owner, projectId: project, role: 'user', source: 'user', content: '对' });
  const question2 = await appendMessage({
    ownerId: owner, projectId: project, role: 'agent', source: 'ai',
    content: '那这个例子的边界条件是什么？',
  });
  const ctxSignals = await buildWritingContext({ ownerId: owner, projectId: project, stage: 'capture' });
  assert(ctxSignals.confirmedPoints.some((s) => s.value.includes('现场细节')), '确认应关联到具体追问');
  assert(ctxSignals.openQuestions.some((s) => s.sourceId === question2.id), '后续未答追问必须保留');
  assert(!ctxSignals.openQuestions.some((s) => s.sourceId === question1.id), '已确认的追问不再算未决');
  ok('确认/未决：确认关联具体观点，后续追问不被历史确认吞掉');

  // 3) 起草 Prompt 真用统一上下文：抓注入 fetch 的 body 验证观点/出处/反证/结构/推断栏。
  const authorCard = await addIdeaCard({
    ownerId: owner, projectId: project, tag: 'scene',
    content: '维修铺老板先问故障现象，再看零件编号', source: 'user',
  });
  const materialCard = await addIdeaCard({
    ownerId: owner, projectId: project, tag: 'evidence',
    content: '报修记录里同一零件反复出现', source: 'knowledge', sourceRef: 'kb-1',
  });
  const counterCard = await addIdeaCard({
    ownerId: owner, projectId: project, tag: 'boundary',
    content: '小城样本有限，不能推广到连锁门店', source: 'user', counter: '样本只覆盖小城维修铺',
  });
  const built = await buildWritingContext({ ownerId: owner, projectId: project, stage: 'draft' });
  const directPrompt = buildDraftPrompt(built, '写成一段');
  assert(directPrompt.includes(authorCard.id) && directPrompt.includes(materialCard.id), 'Prompt 应带作者观点与素材出处编号');
  assert(directPrompt.includes('样本只覆盖小城维修铺') && directPrompt.includes('边界条件'), 'Prompt 应带反证与未决问题');
  assert(directPrompt.includes('第一章 先问现象') && directPrompt.includes('AI 推断'), 'Prompt 应带结构与 AI 推断栏');

  let capturedBody = '';
  const config = {
    provider: 'custom', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test',
    model: 'test-model', temperature: 0.4, maxTokens: 1024,
  };
  const turn = await runTurn({
    ownerId: owner, projectId: project, text: '写成一段草稿', config,
    fetchImpl: async (_url, init) => {
      capturedBody = String(init?.body ?? '');
      return new Response(JSON.stringify({
        choices: [{ message: { content: `草稿正文：先问故障现象。TRACE: ${authorCard.id}` } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  assert(turn.intent === 'draft', '本轮应路由到起草');
  assert(capturedBody.length > 0, '必须真的发生一次带 body 的模型调用');
  const sentPrompt = JSON.parse(capturedBody).messages?.[1]?.content ?? '';
  for (const needle of ['作者原话', '核心观点', authorCard.id, materialCard.id, counterCard.id,
    '样本只覆盖小城维修铺', '边界条件', '第一章 先问现象', 'AI 推断']) {
    assert(sentPrompt.includes(needle), `抓取的 fetch body 必须包含：${needle}`);
  }
  // Must Fix 1：作者原话栏只能有作者消息，教练/主编的 ai 消息不得被标成 user 塞进去。
  // P9.4 结构化任务说明把作者栏改成「必须保留的作者原话/经历/证据」，断言跟随新标题。
  const authorSection = sentPrompt.slice(
    sentPrompt.indexOf('必须保留的作者原话/经历/证据：'),
    sentPrompt.indexOf('可追溯来源编号'),
  );
  assert(authorSection.includes('写成一段草稿'), '作者原话栏应含作者本轮原话');
  assert(!authorSection.includes('你刚说的现场细节') && !authorSection.includes('那这个例子的边界条件'),
    '作者原话栏不得混入 AI 教练消息');
  assert(turn.messages.some((m) => m.content.includes('草稿正文')), '有效草稿应落库到消息');
  // 防回归：快照必须记录本轮结束后的阶段（draft），不能停在轮次开始时的 outline，
  // 否则下一次 resume 会读回旧阶段并报告「上次停在第 outline 阶段」。
  const afterDraftSnap = await latestContextSnapshot(owner, project);
  assert(afterDraftSnap?.stage === 'draft' && afterDraftSnap?.payload?.stageFromRevision === 'draft',
    '起草轮快照记录本轮结束后阶段 draft，供下一次 resume 正确恢复');
  ok('起草：Handler 真消费 WritingContext，fetch body 含观点/出处/反证/结构/推断');

  // 4) resume 读历史快照、不读自己刚写的，并把历史阶段写回项目版本行。
  const prior = await saveContextSnapshot({
    ownerId: owner, projectId: project, stage: 'outline', contextHash: 'prior-hash',
    payload: {
      goal: { title: 'P6.1 上下文测试稿' },
      structure: [{ chapterIdx: 1, title: '第一章 先问现象', claim: '别急着换零件', gap: '缺边界' }],
      corePoints: [{ value: '先问故障现象', source: 'user', sourceId: authorCard.id }],
      stage: 'outline',
      // 人类写作阶段字段：ContextStage 意图值（resume）不能当阶段。
      stageFromRevision: 'outline',
    },
  });
  const resumeTurn = await runTurn({ ownerId: owner, projectId: project, text: '继续刚才的文章', config: null });
  const newest = await latestContextSnapshot(owner, project);
  assert(newest && newest.id !== prior.id, 'resume 本轮仍写快照，但不能覆盖历史快照');
  const revision = await ensureProjectRevision(owner, project);
  assert(revision.stage === 'outline', 'resume 应把历史阶段 outline 写回版本行');
  assert(resumeTurn.messages.some((m) => m.content.includes('上次停在第 outline 阶段')), '恢复说明应报告历史阶段而非 resume');
  assert(resumeTurn.messages.some((m) => m.content.includes('最近一章是《第一章 先问现象》')), '恢复说明应带出历史章节标题，接回具体文章');
  assert(!resumeTurn.messages.some((m) => m.content.includes('第 resume 阶段')), '恢复说明绝不能显示第 resume 阶段');
  // 连续两次 resume：第二次读到的上一轮快照 stage=resume，但阶段仍须报告 outline。
  const resumeTurn2 = await runTurn({ ownerId: owner, projectId: project, text: '继续刚才的文章', config: null });
  assert(resumeTurn2.messages.some((m) => m.content.includes('上次停在第 outline 阶段'))
    && !resumeTurn2.messages.some((m) => m.content.includes('第 resume 阶段')),
    '连续 resume 仍应报告历史阶段 outline，不报告 resume');
  assert(resumeTurn2.messages.some((m) => m.content.includes('最近一章是《第一章 先问现象》')),
    '连续 resume 仍能带出历史章节标题，不因恢复快照漂移丢失文章落点');
  const revision2 = await ensureProjectRevision(owner, project);
  assert(revision2.stage === 'outline', '连续 resume 也不得把 resume 写进版本行');
  ok('resume：读本轮之前快照，阶段写回版本行，连续 resume 阶段不漂移');

  console.log('check:p6-1-2 全部通过（真实 AI 未配置，不宣称体验通过）');
} finally {
  // P6.1：本脚本直接写真实库，按本轮随机 owner/project 清理全部落行，不留孤儿数据污染库。
  const cleanup = [
    ['delete from llm_calls where owner_id=$1', owner],
    ['delete from agent_handoffs where owner_id=$1', owner],
    ['delete from writing_context_snapshots where owner_id=$1', owner],
    ['delete from agent_tasks where owner_id=$1', owner],
    ['delete from idea_cards where owner_id=$1', owner],
    ['delete from messages where owner_id=$1', owner],
    ['delete from project_revisions where owner_id=$1', owner],
    ['delete from llm_quotas where owner_id=$1', owner],
    ['delete from chapters where project_id=$1', project],
    ['delete from projects where id=$1', project],
    ['delete from users where id=$1', owner],
  ];
  for (const [sql, param] of cleanup) {
    await client.query(sql, [param]).catch((err) => {
      console.error(`FAIL: 清理测试数据失败（${sql}）：${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    });
  }
  await client.end();
}
