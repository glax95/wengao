/**
 * UX-2 专项回归：真调仓储 + 真调纯函数，随机 UUID 数据，测后清理。
 *
 * 覆盖：①自然语言开场首句以 user 原样落库（trace 空、不摘要改写）且 owner 隔离；
 *      ②工作名派生纯函数（去前缀/截断/回落）；③新建与列表重进落点一致（源码断言）；
 *      ④五阶段入口存在且旧 10 项 Tab 已退出项目布局；⑤驾驶底层 L0–L4 契约未变。
 * 不注入外部服务，不读真实用户配置（只从 .env.local 取本机库连接）。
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
const { titleFromOpening } = await import('../lib/opening.ts');
const { createProject } = await import('../lib/repo/writing.ts');
const { appendMessage, listMessages } = await import('../lib/repo/conversation.ts');
const { DRIVE_LEVELS, DRIVE_LEVEL_LABELS } = await import('../lib/agent/types.ts');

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
await client.connect();
const owner = crypto.randomUUID();
const other = crypto.randomUUID();
const created = [];

try {
  // ---------- 1. 工作名派生纯函数 ----------
  assert(titleFromOpening('  我想写写那次复盘为什么没变成学习  ') === '那次复盘为什么没变成学习', '去「我想写写」前缀');
  assert(titleFromOpening('我有一个主题') === '主题', '去「我有一个」前缀');
  assert(titleFromOpening('关于拖延的那些事') === '拖延的那些事', '去「关于」前缀');
  assert(titleFromOpening('   ') === '未命名稿子', '空 opening 回落默认名');
  const long = '甲'.repeat(30);
  const derived = titleFromOpening(long);
  assert(derived.length === 25 && derived.endsWith('…'), '超长 opening 截到 24 字加省略号');
  ok('工作名派生：去前缀 / 回落 / 截断全对');

  // ---------- 2. 首句原样落库 + trace 空 + owner 隔离 ----------
  const draft = {
    title: titleFromOpening('我想写写那次复盘为什么没变成学习'),
    premise: '', reader: '', promise: '', modelType: '',
    frameworkName: '', frameworkParts: [], boundary: '',
  };
  const project = await createProject(owner, draft);
  created.push(project.id);
  const opening = '我想写写那次复盘为什么没变成学习，明明大家都做了记录。';
  const row = await appendMessage({ ownerId: owner, projectId: project.id, role: 'user', source: 'user', content: opening, trace: [] });
  assert(row.content === opening, '首句原样入库，未被摘要或改写');
  assert(Array.isArray(row.trace) && row.trace.length === 0, '作者原话 trace 为空');
  assert(row.role === 'user' && row.source === 'user', '首句角色与来源都是 user');

  const msgs = await listMessages(owner, project.id);
  assert(msgs.length >= 1 && msgs.some((m) => m.content === opening), '工作台能读回首句');
  await mustThrow(
    () => listMessages(other, project.id),
    '非作者读该项目消息被拒（owner 隔离）',
  );
  await mustThrow(
    () => appendMessage({ ownerId: other, projectId: project.id, role: 'user', source: 'user', content: '越权', trace: [] }),
    '非作者写入该项目消息被拒',
  );
  ok('首句原样落库 + trace 空 + 读写 owner 隔离');

  // ---------- 3. 源码静态断言：落点一致 / 五阶段入场 / 驾驶契约 ----------
  const actions = readFileSync(path.resolve('app/studio/actions.ts'), 'utf8');
  const studioList = readFileSync(path.resolve('app/studio/page.tsx'), 'utf8');
  const layout = readFileSync(path.resolve('app/studio/[id]/layout.tsx'), 'utf8');
  const stageNav = readFileSync(path.resolve('components/features/StageNav.tsx'), 'utf8');
  const drive = readFileSync(path.resolve('components/features/DriveControl.tsx'), 'utf8');
  const newPage = readFileSync(path.resolve('app/studio/new/page.tsx'), 'utf8');
  const openingForm = readFileSync(path.resolve('components/features/OpeningForm.tsx'), 'utf8');

  assert(/\/studio\/\$\{project.id\}\/workbench/.test(actions), '新建落工作台');
  assert(/\/studio\/\$\{project.id\}\/workbench/.test(studioList), '列表重进也落工作台（落点一致）');
  assert(/StageNav/.test(layout) && !/<StageTabs/.test(layout), '项目布局用五阶段条，10 项 Tab 退出');
  for (const stage of ['构思', '结构', '写作', '审校', '交付']) {
    assert(stageNav.includes(stage), `五阶段含「${stage}」`);
  }
  assert(/更多工具/.test(stageNav), '辅助工具收进更多工具');
  assert(/你现在最想写什么/.test(newPage), '新建页是自然语言开场提问');
  assert(/name="opening"/.test(openingForm), '开场表单收 opening 而非工作名表单');
  assert(/appendMessage/.test(actions), '新建 action 写首句进对话');
  assert(/协作模式/.test(drive) && !/DRIVE \/ 驾驶等级/.test(drive), '驾驶控件前台用人话，不暴露内部标签');
  assert(DRIVE_LEVELS.join(',') === 'L0,L1,L2,L3,L4', '驾驶底层等级契约未变');
  assert(Object.keys(DRIVE_LEVEL_LABELS).length === 5, '驾驶等级说明仍是五档');
  ok('落点一致 / 五阶段入场 / 自然语言开场 / 驾驶契约不变');

  // ---------- 4. 旧路由仍在（不删功能） ----------
  const routes = ['setup', 'interview', 'knowledge', 'rules', 'audit', 'export', 'growth', 'dna', 'ablation'];
  for (const r of routes) {
    const p = path.resolve(`app/studio/[id]/${r}/page.tsx`);
    assert(readFileSync(p, 'utf8').length > 0, `旧路由 /${r} 仍存在`);
  }
  ok('旧功能路由全部保留，无一删除');

  console.log('=== UX-2 专项回归全部通过 ===');
} finally {
  // 精确清理本次数据
  if (created.length) {
    await client.query(`delete from messages where project_id in (select unnest($1::uuid[]))`, [created]);
    await client.query(`delete from projects where id in (select unnest($1::uuid[]))`, [created]);
    await client.query(`delete from users where id in ($1::uuid, $2::uuid)`, [owner, other]);
  }
  await client.end();
}
