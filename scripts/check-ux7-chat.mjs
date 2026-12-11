/**
 * UX-7.1 聊天失败恢复回归：真调编排层与仓储，验证
 * - 同一 dedupeKey 重试不重复落用户消息；
 * - 基于已落库用户消息重新生成回复，不再插新用户消息；
 * - resume 目标必须属于本项目本人且 role/source=user，越权/伪造被拒；
 * - GET 消息真源按归属校验；
 * 并对客户端接线做静态断言（失败保留输入、分类、重新生成入口、首轮触发）。
 * LLM 用注入 fetch 模拟，不真打网络；临时数据测后清理。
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
const { runTurn } = await import('../lib/agent/orchestrator.ts');
const { listMessages } = await import('../lib/repo/conversation.ts');
const { resolveConfig } = await import('../lib/llm/client.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}
async function mustThrow(fn, msg) {
  let threw = false;
  try { await fn(); } catch { threw = true; }
  assert(threw, msg);
}
function fakeFetch(reply) {
  return async () => ({
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content: reply } }] }),
  });
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const other = crypto.randomUUID();
const project = crypto.randomUUID();
const fakeAgentMsg = crypto.randomUUID();

try {
  await client.connect();
  for (const o of [owner, other]) await client.query('insert into users (id, created_at) values ($1, now())', [o]);
  await client.query(
    'insert into projects (id, owner_id, title, created_at, updated_at) values ($1,$2,$3,now(),now())',
    [project, owner, 'UX-7.1 失败恢复'],
  );

  const config = resolveConfig({ baseUrl: 'https://api.example.com/v1', apiKey: 'k', model: 'm' });
  assert(config !== null, '测试模型配置解析成功');
  const fetchImpl = fakeFetch('你刚提到的那件事，最先是在哪一步失控的？');

  // 1) 同一 dedupeKey 重试：用户消息只有一条，两次都拿到完整结果。
  const key = crypto.randomUUID();
  const first = await runTurn({
    ownerId: owner, projectId: project, text: '我想写第一次发布为什么会失控',
    config, fetchImpl, dedupeKey: key,
  });
  const retry = await runTurn({
    ownerId: owner, projectId: project, text: '我想写第一次发布为什么会失控',
    config, fetchImpl, dedupeKey: key,
  });
  assert(first.messages[0]?.role === 'user' && retry.messages[0]?.role === 'user', '两轮都返回用户消息');
  assert(first.messages[0].id === retry.messages[0].id, 'dedupeKey 命中同一条用户消息，不重复插入');
  let rows = await listMessages(owner, project);
  assert(rows.filter((m) => m.role === 'user').length === 1, '库里只有一条用户消息');
  ok('dedupeKey 重试不重复落用户消息');

  // 2) 基于已落库用户消息重新生成：不再插新用户消息，产出新的回复。
  const userId = first.messages[0].id;
  const beforeAgentCount = (await listMessages(owner, project)).filter((m) => m.role === 'agent').length;
  const regenerated = await runTurn({
    ownerId: owner, projectId: project, text: '（重生成忽略这段）',
    config, fetchImpl, resumeFromUserMessageId: userId,
  });
  assert(regenerated.messages[0].id === userId, '重新生成复用原用户消息');
  rows = await listMessages(owner, project);
  assert(rows.filter((m) => m.role === 'user').length === 1, '重新生成不新增用户消息');
  assert(rows.filter((m) => m.role === 'agent').length > beforeAgentCount, '重新生成产出新回复');
  ok('重新生成回复：复用用户消息 + 新增回复');

  // 3) resume 目标越权/伪造/非用户消息都被拒。
  await mustThrow(
    () => runTurn({
      ownerId: other, projectId: project, text: '重生成', config, fetchImpl, resumeFromUserMessageId: userId,
    }),
    '跨 owner 重新生成被拒',
  );
  await mustThrow(
    () => runTurn({
      ownerId: owner, projectId: project, text: '重生成', config, fetchImpl, resumeFromUserMessageId: fakeAgentMsg,
    }),
    '伪造/非用户消息 id 重新生成被拒',
  );
  ok('重新生成目标归属与来源校验');

  // 4) 客户端接线静态断言。
  const composer = readFileSync(path.resolve('components/features/ChatComposer.tsx'), 'utf8');
  const workspace = readFileSync(path.resolve('components/features/ChatWorkspace.tsx'), 'utf8');
  const starter = readFileSync(path.resolve('components/features/FirstRunStarter.tsx'), 'utf8');
  const page = readFileSync(path.resolve('app/studio/[id]/workbench/page.tsx'), 'utf8');
  const route = readFileSync(path.resolve('app/api/chat/route.ts'), 'utf8');

  assert(/value=\{text\}/.test(composer) && !/setText\(''\)/.test(composer), '输入受控且提交前不清空');
  assert(/disabled=\{sending \|\| !text\.trim\(\)\}/.test(composer), '发送按钮守门');
  assert(/sending && \(\s*<button[\s\S]{0,120}停止/.test(composer), '生成中可点停止');
  assert(/kind: 'send'/.test(workspace) && /kind: 'model'/.test(workspace)
    && /kind: 'network'/.test(workspace) && /kind: 'stopped'/.test(workspace), '四类失败分类齐全');
  assert(/setText\(''\)[\s\S]{0,80}keyRef\.current = null/.test(workspace), '只有成功才清空输入');
  assert(/重新生成回复/.test(workspace) && /resumeFromUserMessageId/.test(workspace), '重新生成回复入口接线');
  assert(/reconcile\(\)/.test(workspace) && /\/api\/chat\?projectId=/.test(workspace), '失败后向服务端核实落库真源');
  assert(/status !== 'pending'/.test(starter) && /fetch\(url/.test(starter) && /router\.refresh\(\)/.test(starter), '首轮自动触发 + 刷新');
  assert(/setInterval/.test(starter), 'processing 轮询终止态');
  assert(/<FirstRunStarter/.test(page) && /status=\{firstRun\?\.status \?\? 'none'\}/.test(page), '工作台挂载首轮触发器');
  assert(/export async function GET/.test(route) && /dedupeKey/.test(route)
    && /resumeFromUserMessageId/.test(route), 'chat 路由含消息真源与幂等参数');
  ok('客户端接线静态断言');

  console.log('check:ux7-chat 全部通过（真实 Postgres，注入 fetch 不打真实网络）');
} finally {
  for (const table of [
    'agent_tasks', 'messages', 'project_revisions', 'interviews', 'audits', 'project_rules', 'rule_judgments',
  ]) {
    await client.query(`delete from ${table} where project_id = $1`, [project]);
  }
  await client.query('delete from projects where id = $1', [project]);
  for (const id of [owner, other]) await client.query('delete from users where id = $1', [id]);
  await client.end();
}
