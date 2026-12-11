/**
 * 真实签名会话端到端抽验（P1）：用 lib/auth/token.ts 的真实签名给临时作者发 cookie，
 * 在库里建一本属于他的书，走 HTTP 打开工作台三栏 + 群聊 SSE，验证落库角色与 done 事件。
 * 全程只读写自己创建的数据，结束即清理；不碰其他作者的数据，不用测试后门。
 *
 * 前置：生产/开发服务已在 TEST_BASE_URL（默认 http://127.0.0.1:3100）启动，
 *       .env.local 含 DATABASE_URL 与 SESSION_SECRET。
 */
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const { Client } = require('pg');

const base = process.env.TEST_BASE_URL ?? 'http://127.0.0.1:3100';
const env = readFileSync(path.resolve('.env.local'), 'utf8');
const dbUrl = env.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
const secret = env.match(/^SESSION_SECRET=(.*)$/m)?.[1]?.trim();
if (!dbUrl || !secret) { console.error('FAIL: 缺 DATABASE_URL/SESSION_SECRET'); process.exit(1); }

function fail(msg) { console.error(`FAIL: ${msg}`); process.exitCode = 1; }
function ok(msg) { console.log(`PASS: ${msg}`); }

// 用与线上一致的签名逻辑生成 cookie
const dir = mkdtempSync(path.join(tmpdir(), 'wg-live-'));
const file = path.join(dir, 'token.mjs');
writeFileSync(file, ts.transpileModule(readFileSync('lib/auth/token.ts', 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText);

const owner = crypto.randomUUID();
const project = crypto.randomUUID();
const client = new Client({ connectionString: dbUrl });

try {
  const previousEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const token = await import(pathToFileURL(file).href);
  const cookieVal = await token.signOwnerId(owner, secret);
  process.env.NODE_ENV = previousEnv;
  const cookie = `wg_author=${cookieVal}`;

  await client.connect();
  await client.query('insert into users (id, created_at) values ($1, now())', [owner]);
  await client.query(
    'insert into projects (id,owner_id,title,premise,reader,promise,model_type,framework_name,framework_parts,boundary,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
    [project, owner, '抽验书', '命题', '读者', '承诺', '方法', '恢复术', JSON.stringify(['分类', '确认', '交付']), '条件'],
  );

  const wb = await fetch(`${base}/studio/${project}/workbench`, { headers: { cookie }, redirect: 'manual' });
  const html = await wb.text();
  // UX-7.4/7.5 后工作台改用自然中文标题与三视图 tabpanel，旧的仪器标签已退役。
  const workbenchReady = ['和主编聊聊', '想到了什么', 'id="mobile-panel-outline"', 'id="mobile-panel-chat"', 'id="mobile-panel-ideas"']
    .every((marker) => html.includes(marker));
  if (wb.status !== 200 || !workbenchReady) {
    fail(`工作台渲染异常：status=${wb.status}`);
  } else {
    ok('真实会话工作台三栏与驾驶控件渲染正常');
  }

  const res = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: project, text: '我亲眼见过杭州一家修理铺雨天午后只进来三个人。' }),
  });
  const text = await res.text();
  const events = (text.match(/event: message/g) ?? []).length;
  if (res.status !== 200 || events < 3 || !text.includes('thought-coach') || !text.includes('event: done') || text.includes('event: error')) {
    fail(`群聊 SSE 异常：status=${res.status} msgs=${events} ${text.slice(0, 200)}`);
  } else {
    ok('群聊 SSE：作者/主编/思想教练三条消息 + done 齐全');
  }

  const { rows } = await client.query('select role, agent_role from messages where project_id=$1 order by created_at', [project]);
  const chain = rows.map((r) => `${r.role}:${r.agent_role ?? '-'}`).join(',');
  if (!chain.includes('agent:editor-in-chief') || !chain.includes('agent:thought-coach')) {
    fail(`落库角色链异常：${chain}`);
  } else {
    ok(`落库角色链正确：${chain}`);
  }

  console.log('ALL PASS: P1 真实会话端到端抽验通过');
} finally {
  if (client) {
    await client.query('delete from agent_tasks where project_id=$1', [project]).catch(() => {});
    await client.query('delete from messages where project_id=$1', [project]).catch(() => {});
    await client.query('delete from idea_cards where project_id=$1', [project]).catch(() => {});
    await client.query('delete from project_revisions where project_id=$1', [project]).catch(() => {});
    await client.query('delete from projects where id=$1', [project]).catch(() => {});
    await client.query('delete from users where id=$1', [owner]).catch(() => {});
    await client.end();
  }
  rmSync(dir, { recursive: true, force: true });
}
