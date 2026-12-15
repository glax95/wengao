/**
 * P16 阶段 3 回归：P14 采访 scope 真正贯通写作上下文与 Coach Prompt。
 *
 * 覆盖：POST scope 静态链路、Topic 项目绑定与跨项目拒绝、
 * WritingTask owner/project 校验、Prompt 显式选题/缺口/来源/任务字段。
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

const {
  buildWritingContext,
} = await import('../lib/agent/writing-context.ts');
const { buildCoachPrompt } = await import('../lib/agent/coach-generation.ts');
const {
  startInterview, getActiveInterview, InterviewAccessError,
} = await import('../lib/repo/interview-sessions.ts');
const { createProject } = await import('../lib/repo/writing.ts');
const { createTopic, updateTopic, getTopic } = await import('../lib/repo/topics.ts');
const { createWritingOutput } = await import('../lib/repo/writing-outputs.ts');
const { createDailyEntry } = await import('../lib/repo/daily-entries.ts');
const { applyP13Migrations } = await import('../scripts/p13-migrate.mjs');

const pg = (await import('pg')).default;

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}
async function mustThrow(fn, msg) {
  let threw = false;
  try { await fn(); } catch { threw = true; }
  assert(threw, msg);
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const other = crypto.randomUUID();

try {
  await client.connect();
  await applyP13Migrations(client);
  await client.query('insert into users (id, created_at) values ($1, now()), ($2, now())', [owner, other]);

  const routeText = readFileSync(path.resolve(process.cwd(), 'app/api/interviews/session/route.ts'), 'utf8');
  assert(routeText.includes('interview: { scope }'), 'POST /api/interviews/session 必须把校验后的 scope 传给上下文装配');
  ok('API 路由：scope 已传入 buildWritingContext，不再走默认 project');

  const projectA = await createProject(owner, { title: 'P16 选题采访稿 A' });
  const projectB = await createProject(owner, { title: 'P16 选题采访稿 B' });

  const { entry: sourceEntry } = await createDailyEntry(owner, {
    rawInput: '客户真正买的是确定性：他们要知道下一步谁负责、什么时候交付。',
    requestKey: `p16-scope-entry-${crypto.randomUUID()}`,
    localDate: '2026-12-12',
    timezone: 'Asia/Shanghai',
  });
  const topic = await createTopic(owner, {
    rawInput: '客户为什么愿意为确定性付费',
    title: '确定性交付',
    sourceRefs: [{ type: 'daily_entry', id: sourceEntry.id, locator: '客户真正买的是确定性' }],
  });
  const coreQuestion = '客户为什么愿意为确定性付费，而不是为更多功能付费？';
  await updateTopic(owner, topic.id, {
    coreQuestion,
    coreAngle: '从交付责任而非功能数量解释续费',
    evidenceGaps: ['缺少客户原话', '缺少反例'],
    confirmFields: ['coreAngle'],
  });

  /* ---------- 1. topic scope 进入上下文 ---------- */
  const topicScope = { type: 'topic', id: topic.id };
  const ctxA = await buildWritingContext({
    ownerId: owner,
    projectId: projectA.id,
    stage: 'capture',
    interview: { scope: topicScope },
  });
  assert(ctxA.topic?.id === topic.id && ctxA.topic.coreQuestion === coreQuestion, '上下文必须带真实 Topic 核心问题');
  assert(ctxA.topic.confirmedFields.includes('coreAngle'), '作者确认角度必须单列进入上下文');
  assert(ctxA.topic.sourceRefs.some((r) => r.id === sourceEntry.id), '选题关联来源及原文位置必须进入上下文');
  assert(ctxA.materialGaps.includes('缺少客户原话'), '选题证据缺口必须进入 materialGaps');
  ok('Topic 上下文：标题/核心问题/确认角度/证据缺口/来源位置齐全');

  /* ---------- 2. Prompt 显式包含 Topic 字段 ---------- */
  const prompt = buildCoachPrompt(ctxA, []);
  for (const fragment of [topic.title, coreQuestion, '从交付责任而非功能数量解释续费', '缺少客户原话', sourceEntry.id]) {
    assert(prompt.user.includes(fragment), `Coach Prompt 必须包含：${fragment}`);
  }
  assert(prompt.user.includes('[当前选题]') && prompt.user.includes('[选题关联来源及原文位置'), 'Prompt 必须有独立的选题与来源区块');
  ok('Coach Prompt：Topic 字段、缺口、关联来源均显式成块');

  /* ---------- 3. 首次采访绑定项目，跨项目拒绝 ---------- */
  const started = await startInterview({ ownerId: owner, projectId: projectA.id, scope: topicScope });
  assert(started.created && started.view.session.scopeType === 'topic' && started.view.session.scopeId === topic.id, '主题采访应创建 topic scope session');
  const bound = await getTopic(owner, topic.id);
  assert(bound?.scopeProjectId === projectA.id, '首次主题采访应把 Topic 绑定到当前项目');
  await mustThrow(
    () => buildWritingContext({ ownerId: owner, projectId: projectB.id, stage: 'capture', interview: { scope: topicScope } }),
    '跨项目访问同一 Topic 必须拒绝，不静默降级为 project 级采访',
  );
  await mustThrow(
    () => getActiveInterview(owner, projectB.id, topicScope),
    'GET 侧跨项目读取 topic scope 必须拒绝',
  );
  await mustThrow(
    () => buildWritingContext({ ownerId: other, projectId: projectA.id, stage: 'capture', interview: { scope: topicScope } }),
    '跨 owner 访问 Topic 必须拒绝',
  );
  ok('项目/owner 隔离：Topic 首次采访绑定，跨项目与跨 owner 一律拒绝');

  /* ---------- 4. writing_task scope 校验与 Prompt ---------- */
  const output = await createWritingOutput(owner, {
    projectId: projectA.id,
    title: '确定性交付 long form',
    profile: {
      contentForm: 'long_form',
      primaryPurpose: 'persuade',
      channelFamily: 'article_platform',
      audience: { description: '正在做客户续费的团队负责人' },
      constraints: { desiredTone: '克制' },
    },
  });
  const taskScope = { type: 'writing_task', id: output.output.id };
  const ctxTask = await buildWritingContext({
    ownerId: owner,
    projectId: projectA.id,
    stage: 'capture',
    interview: { scope: taskScope },
  });
  assert(ctxTask.writingTask?.contentForm === 'long_form' && ctxTask.writingTask.audience.includes('团队负责人'), 'WritingTask 形态与受众必须进入上下文');
  const taskPrompt = buildCoachPrompt(ctxTask, []);
  assert(taskPrompt.user.includes('[当前写作任务]') && taskPrompt.user.includes('article_platform'), 'Prompt 必须显式包含写作任务形态/目的/渠道/受众');
  await mustThrow(
    () => buildWritingContext({ ownerId: owner, projectId: projectB.id, stage: 'capture', interview: { scope: taskScope } }),
    '跨项目 WritingTask 必须拒绝',
  );
  await mustThrow(
    () => startInterview({ ownerId: owner, projectId: projectB.id, scope: taskScope }),
    '跨项目 WritingTask 不得创建采访 session',
  );
  ok('WritingTask 上下文：形态/目的/渠道/受众进入 Prompt，跨项目拒绝');

  /* ---------- 5. 不同 Topic 的采访上下文不串题 ---------- */
  const topic2 = await createTopic(owner, {
    rawInput: '团队复盘中的责任边界',
    title: '责任边界',
  });
  await updateTopic(owner, topic2.id, { coreQuestion: '复盘时如何区分个人责任和流程责任？' });
  const ctx2 = await buildWritingContext({
    ownerId: owner,
    projectId: projectA.id,
    stage: 'capture',
    interview: { scope: { type: 'topic', id: topic2.id } },
  });
  assert(ctx2.topic?.id === topic2.id && !ctx2.topic.coreQuestion.includes('确定性'), '同一项目不同 Topic 的上下文必须隔离');
  ok('多 Topic 隔离：各自核心问题独立，不串题');

  console.log(`\n[P16-SCOPE] ${passed} PASS / ${failed} FAIL`);
} catch (error) {
  console.error('[P16-SCOPE] 中断：', error instanceof Error ? error.message : String(error));
} finally {
  await client.end();
  if (failed > 0) process.exitCode = 1;
}
