/**
 * P6-2 真实回归：直连数据库、仓储、上下文/交接/调用审计与统一调用层。
 * 覆盖：迁移表存在、快照 append-only+supersedes、handoff 归属校验、
 * invokeModel 五类结果/重试/审计/退款、WritingContext 来源与裁剪、
 * resume 意图、runTurn L1+ 写快照与交接而 L0 不写。
 * 真实模型未配置：这里只证明调用链与降级/重试正确，不宣称真实 AI 通过。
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
  saveContextSnapshot, latestContextSnapshot, appendHandoff, listHandoffs,
  recordLlmCall, listLlmCalls,
} = await import('../lib/repo/agent-context.ts');
const { buildWritingContext, contextHash, snapshotWritingContext } = await import('../lib/agent/writing-context.ts');
const { handoffFromContext, persistHandoff } = await import('../lib/agent/handoffs.ts');
const { invokeModel } = await import('../lib/llm/invoke.ts');
const { detectIntent } = await import('../lib/agent/intents.ts');
const { createAgentTask, addIdeaCard, appendMessage, setDriveLevel, listAgentTasks } = await import('../lib/repo/conversation.ts');
const { runTurn } = await import('../lib/agent/orchestrator.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}
async function mustThrow(fn, msg) {
  let threw = false;
  try { await fn(); } catch { threw = true; }
  assert(threw, msg);
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const other = crypto.randomUUID();
const project = crypto.randomUUID();
const foreignProject = crypto.randomUUID();
const chapterId = crypto.randomUUID();

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
const config = {
  provider: 'custom', baseUrl: 'https://example.invalid/v1', apiKey: 'sk-test-secret-value',
  model: 'test-model', temperature: 0.5, maxTokens: 1024,
};

try {
  await client.connect();
  for (const o of [owner, other]) await client.query('insert into users (id, created_at) values ($1, now())', [o]);
  for (const p of [project, foreignProject]) {
    await client.query(
      'insert into projects (id, owner_id, title, premise, reader, promise, model_type, framework_name, framework_parts, boundary, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
      [p, owner, 'P6-2 测试稿', '命题', '读者', '承诺', '方法', '框架', JSON.stringify(['甲','乙']), '边界'],
    );
  }
  await client.query(
    'insert into chapters (id, project_id, idx, title, claim, body, gap, created_at, updated_at) values ($1,$2,$3,$4,$5,$6,$7,now(),now())',
    [chapterId, project, 1, '第一章', '结论', '正文', '缺口'],
  );

  // 1) 迁移表真实存在
  const { rows: tables } = await client.query(
    "select table_name from information_schema.tables where table_schema='public' and table_name in ('writing_context_snapshots','agent_handoffs','llm_calls','schema_migrations')",
  );
  assert(tables.length === 4, 'P6-2 四张迁移表存在');
  ok('迁移：四张新表 + schema_migrations 就位');

  // 2) 快照 append-only + supersedes 归属校验
  const snap1 = await saveContextSnapshot({
    ownerId: owner, projectId: project, stage: 'draft', contextHash: 'hash-1', payload: { corePoints: ['观点一'] },
  });
  const snap2 = await saveContextSnapshot({
    ownerId: owner, projectId: project, stage: 'draft', contextHash: 'hash-2',
    supersedesId: snap1.id, payload: { corePoints: ['观点一', '观点二'] },
  });
  const latest = await latestContextSnapshot(owner, project, 'draft');
  assert(latest?.id === snap2.id, '最新快照指向后一条，旧快照保留');
  const { rows: both } = await client.query('select id from writing_context_snapshots where project_id=$1', [project]);
  assert(both.length === 2, 'append-only：两条快照都在，未物理覆盖');
  await mustThrow(
    () => saveContextSnapshot({ ownerId: other, projectId: project, stage: 'draft', contextHash: 'x', payload: {} }),
    '非归属者写快照被拒',
  );
  // supersedes 指向别的项目快照应被拒（先造一条外部项目的快照）
  const foreignSnap = await saveContextSnapshot({ ownerId: owner, projectId: foreignProject, stage: 'draft', contextHash: 'fh', payload: {} });
  await mustThrow(
    () => saveContextSnapshot({ ownerId: owner, projectId: project, stage: 'draft', contextHash: 'x', supersedesId: foreignSnap.id, payload: {} }),
    'supersedes 指向跨项目快照被拒',
  );
  ok('上下文快照：append-only + supersedes 链 + owner 隔离');

  // 3) handoff 归属校验：taskId 必须同 owner+project
  const task = await createAgentTask({ ownerId: owner, projectId: project, agentRole: 'editor-in-chief', taskInput: { intent: 'draft' } });
  const handoff = handoffFromContext({
    fromRole: 'editor-in-chief', toRole: 'writing-editor', intent: 'draft',
    context: {
      projectId: project, stage: 'draft', goal: { title: '', premise: '', reader: '', promise: '', boundary: '', frameworkName: '', frameworkParts: [] },
      userWords: [], corePoints: [{ value: '观点一', source: 'user', sourceId: 'c1' }], confirmedPoints: [],
      materials: [], counterEvidence: [], openQuestions: [], avoidExpressions: [],
      structure: [], recentDialogue: [], retrieval: [], driveLevel: 'L3', stageFromRevision: 'writing', aiInferences: [],
    },
  });
  assert(handoff.corePoints[0] === '观点一' && handoff.needsConfirmation === false, 'handoff 从上下文确定性抽取观点');
  await persistHandoff({ ownerId: owner, projectId: project, taskId: task.id, handoff });
  const handoffs = await listHandoffs(owner, project, task.id);
  assert(handoffs.length === 1 && handoffs[0].payload.intent === 'draft', '交接落库并可前序读取');
  await mustThrow(
    () => appendHandoff({ ownerId: other, projectId: project, taskId: task.id, fromRole: 'a', toRole: 'b', intent: 'x', payload: {} }),
    '非归属者写交接被拒',
  );
  await mustThrow(
    () => appendHandoff({ ownerId: owner, projectId: project, taskId: crypto.randomUUID(), fromRole: 'a', toRole: 'b', intent: 'x', payload: {} }),
    '跨任务伪造 taskId 被拒',
  );
  ok('角色交接：结构化要点 + 归属校验 + 前序可读');

  // 4) WritingContext：来源类型、aiInferences 单列、哈希稳定、裁剪
  await addIdeaCard({ ownerId: owner, projectId: project, tag: 'scene', content: '作者原话观点', source: 'user' });
  await addIdeaCard({ ownerId: owner, projectId: project, tag: 'evidence', content: '外部素材', source: 'external', sourceRef: 'knowledge:x', counter: '反证内容' });
  await appendMessage({ ownerId: owner, projectId: project, role: 'user', source: 'user', content: '不要写大词' });
  const ctx = await buildWritingContext({ ownerId: owner, projectId: project, stage: 'draft' });
  assert(ctx.corePoints.some((s) => s.source === 'user'), '核心观点来自作者，带来源');
  assert(ctx.materials.some((s) => s.source === 'external'), '素材来自 external，带来源');
  assert(ctx.counterEvidence.some((s) => s.value.includes('反证')), '反证只取显式 counter 字段');
  assert(ctx.avoidExpressions.some((s) => s.value.includes('不要写')), '避免表达从原话确定性提取');
  assert(ctx.aiInferences.length === 0, 'AI 推断单列且本版为空');
  assert(contextHash(ctx) === contextHash(ctx), '同一上下文哈希稳定');
  const reviewCtx = await buildWritingContext({ ownerId: owner, projectId: project, stage: 'review' });
  assert(reviewCtx.userWords.length === 0, '审校阶段裁剪掉用户原话');
  ok('写作上下文：来源与 id、反证/避免项、aiInferences 单列、按任务裁剪');

  // 5) invokeModel：成功审计 + 不存明文；重试；五类结果；退款幂等
  const goodFetch = async () => jsonResponse({ choices: [{ message: { content: '模型正文' } }], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } });
  const ok1 = await invokeModel({ ownerId: owner, projectId: project, purpose: 'draft', config, messages: [{ role: 'user', content: '写一段' }], fetchImpl: goodFetch });
  assert(ok1.kind === 'success' && ok1.text === '模型正文' && ok1.attempts === 1, 'invokeModel 成功返回正文');
  const calls = await listLlmCalls(owner, project, 'draft');
  assert(calls.length >= 1 && calls[0].status === 'success' && calls[0].model === 'test-model', '成功调用写入审计');
  assert(!JSON.stringify(calls).includes('sk-test-secret-value') && !JSON.stringify(calls).includes('写一段'), '审计不含明文 Key 与完整 Prompt');

  let n = 0;
  const retryFetch = async () => {
    n += 1;
    return n === 1 ? jsonResponse({ error: 'rate' }, 429) : jsonResponse({ choices: [{ message: { content: '重试后成功' } }] });
  };
  const retried = await invokeModel({ ownerId: owner, projectId: project, purpose: 'draft', config, messages: [{ role: 'user', content: '重试测试' }], fetchImpl: retryFetch });
  assert(retried.kind === 'success' && retried.attempts === 2 && n === 2, '限流后重试一次并成功');
  const retryCalls = await listLlmCalls(owner, project, 'draft');
  const retryHash = (await import('node:crypto')).createHash('sha256')
    .update(JSON.stringify([['user', '重试测试']])).digest('hex');
  assert(retryCalls.filter((c) => c.promptHash === retryHash).length === 2, '每次重试都有独立审计行');

  const empty = await invokeModel({ ownerId: owner, projectId: project, purpose: 'draft', config, messages: [{ role: 'user', content: '空' }], fetchImpl: async () => jsonResponse({ choices: [{ message: { content: '' } }] }) });
  assert(empty.kind === 'empty_content', '空正文归类 empty_content');
  const badAuth = await invokeModel({ ownerId: owner, projectId: project, purpose: 'draft', config, messages: [{ role: 'user', content: '鉴权' }], fetchImpl: async () => jsonResponse({ error: 'no' }, 401) });
  assert(badAuth.kind === 'call_failed' && badAuth.attempts === 1, '鉴权失败不重试');
  const unconfigured = await invokeModel({ ownerId: owner, projectId: project, purpose: 'draft', config: null, messages: [{ role: 'user', content: '无配置' }] });
  assert(unconfigured.kind === 'unconfigured', '未配置归类 unconfigured 且不占额度');
  await mustThrow(
    () => recordLlmCall({ ownerId: other, projectId: project, purpose: 'x', provider: 'custom', model: 'm', promptHash: 'h', status: 'success', latencyMs: 0, attempt: 1 }),
    '非归属者写调用审计被拒',
  );
  await mustThrow(
    () => recordLlmCall({ ownerId: owner, projectId: project, purpose: 'x', provider: 'custom', model: 'm', promptHash: 'h', status: 'success', latencyMs: 0, attempt: 1, taskId: crypto.randomUUID() }),
    '调用审计伪造 taskId 被拒',
  );

  // business_invalid + 退款：keyless 会计配额，业务未采纳应退还且只退一次。
  const { quotaStatus } = await import('../lib/llm/quota.ts');
  const keylessCfg = { ...config, provider: 'keyless' };
  const before = await quotaStatus(owner, 'keyless');
  const biz = await invokeModel({
    ownerId: owner, projectId: project, purpose: 'draft', config: keylessCfg,
    messages: [{ role: 'user', content: '业务校验测试' }],
    fetchImpl: async () => jsonResponse({ choices: [{ message: { content: '正文但无 TRACE' } }] }),
  });
  assert(biz.kind === 'success', '业务校验前模型调用成功');
  await biz.markBusinessInvalid('测试：缺 TRACE');
  await biz.markBusinessInvalid('测试：重复调用应幂等');
  const after = await quotaStatus(owner, 'keyless');
  assert(after.used === before.used, 'business_invalid 退还额度且幂等，不多退');
  const bizCalls = await listLlmCalls(owner, project, 'draft');
  assert(bizCalls.filter((c) => c.status === 'business_invalid').length === 1, 'business_invalid 只记一条审计，原 success 行保留');
  ok('统一调用层：五类结果 + 限流重试 + 逐次审计 + 无明文 + 归属校验 + 业务拒绝退款幂等');

  // 6) resume 意图识别 + runTurn L1+ 写快照/交接，L0 不写
  assert(detectIntent('继续刚才的文章') === 'resume', '继续刚才识别为 resume');
  assert(detectIntent('接着上次写') === 'resume', '接着上次写识别为 resume');
  await setDriveLevel(owner, project, 'L3');
  const beforeL3 = await client.query('select count(*)::int as n from writing_context_snapshots where project_id=$1', [project]);
  await runTurn({ ownerId: owner, projectId: project, text: '这是一个新观点', config: null });
  const afterL3 = await client.query('select count(*)::int as n from writing_context_snapshots where project_id=$1', [project]);
  assert(afterL3.rows[0].n === beforeL3.rows[0].n + 1, 'L1+ 每轮写一条上下文快照');
  const tasksAfter = await listAgentTasks(owner, project);
  const latestTaskId = tasksAfter[tasksAfter.length - 1].id;
  const turnHandoffs = await listHandoffs(owner, project, latestTaskId);
  assert(turnHandoffs.length >= 1, 'L1+ 每轮写一条交接');
  assert(turnHandoffs[0].fromRole === 'editor-in-chief' && Array.isArray(turnHandoffs[0].payload.corePoints), '交接含主编→角色与真实观点要点');

  await setDriveLevel(owner, project, 'L0');
  const beforeL0 = await client.query('select count(*)::int as n from writing_context_snapshots where project_id=$1', [project]);
  await runTurn({ ownerId: owner, projectId: project, text: 'L0 手动观点', config: null });
  const afterL0 = await client.query('select count(*)::int as n from writing_context_snapshots where project_id=$1', [project]);
  assert(afterL0.rows[0].n === beforeL0.rows[0].n, 'L0 不写上下文快照');
  ok('编排：resume 意图 + L1+ 写快照交接 + L0 早退不越界');

  console.log('check:p6-2 全部通过（真实 AI 能力待配置，未宣称通过）');
} finally {
  await client.end();
}
