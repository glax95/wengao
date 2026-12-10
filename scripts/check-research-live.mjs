/**
 * 真实签名会话端到端抽验（P2）：用 lib/auth/token.ts 的真实签名发 cookie，
 * 走 HTTP 打开知识库页 → POST 登记（粘贴 + 最小 API 凭证）→ GET 列表（验无密文）
 * → 工作台群聊检索命中 → DELETE 撤销（验凭证清除）。
 * 全程只读写自己创建的数据，结束即清理；不用测试后门、不硬编码密钥。
 *
 * 前置：服务已在 TEST_BASE_URL（默认 http://127.0.0.1:3100）启动。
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

function fail(msg) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
function ok(msg) { console.log(`PASS: ${msg}`); }

const dir = mkdtempSync(path.join(tmpdir(), 'wg-p2-live-'));
const tokenFile = path.join(dir, 'token.mjs');
writeFileSync(tokenFile, ts.transpileModule(readFileSync('lib/auth/token.ts', 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText);

const owner = crypto.randomUUID();
const project = crypto.randomUUID();
const client = new Client({ connectionString: dbUrl });

try {
  const previousEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const token = await import(pathToFileURL(tokenFile).href);
  const cookieVal = await token.signOwnerId(owner, secret);
  process.env.NODE_ENV = previousEnv;
  const cookie = `wg_author=${cookieVal}`;

  await client.connect();
  await client.query('insert into users (id, created_at) values ($1, now())', [owner]);
  await client.query(
    'insert into projects (id,owner_id,title,premise,reader,promise,model_type,framework_name,framework_parts,boundary,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
    [project, owner, 'P2抽验', '命题', '读者', '承诺', '方法', '恢复术', JSON.stringify(['分类', '确认', '交付']), '条件'],
  );

  // 1) 知识库页真实会话可达
  const page = await fetch(`${base}/studio/${project}/knowledge`, { headers: { cookie }, redirect: 'manual' });
  const html = await page.text();
  if (page.status !== 200 || !html.includes('个人知识接入')) fail(`知识库页异常 status=${page.status}`);
  ok('知识库页在真实签名会话下可达');

  // 2) POST 粘贴资料
  const pasted = await fetch(`${base}/api/knowledge`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: project, name: '抽验资料', kind: 'paste', content: '杭州一家修理铺把报修分成两类，先确认零件再决定能否当天完成。反证：雨季零件调拨延迟时承诺不成立。' }),
  });
  const pastedData = await pasted.json();
  if (pasted.status !== 200 || !pastedData.source) fail(`粘贴登记失败 ${JSON.stringify(pastedData)}`);
  if (JSON.stringify(pastedData).includes('credential')) fail('POST 响应泄露凭证字段');
  ok('POST 粘贴资料成功且响应无凭证');

  // 3) POST 最小 API 凭证（密文不外泄）
  const apiRes = await fetch(`${base}/api/knowledge`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: project, name: '抽验连接', kind: 'api', credential: 'sk-live-secret', content: '外部库摘要：行业报告提到效率提升。' }),
  });
  const apiData = await apiRes.json();
  if (apiRes.status !== 200 || !apiData.source) fail(`API 登记失败 ${JSON.stringify(apiData)}`);
  if (JSON.stringify(apiData).includes('sk-live-secret') || JSON.stringify(apiData).includes('credential')) fail('API 响应泄露凭证');
  const rawCred = await client.query('select credential from knowledge_sources where id=$1', [apiData.source.id]);
  if (!rawCred.rows[0].credential.startsWith('v1:') || rawCred.rows[0].credential.includes('sk-live-secret')) fail('数据库凭证非密文');
  ok('最小 API 凭证服务端加密、HTTP 响应不外泄');

  // 4) GET 列表无密文
  const listRes = await fetch(`${base}/api/knowledge?projectId=${project}`, { headers: { cookie } });
  const listData = await listRes.text();
  if (listRes.status !== 200 || listData.includes('credential') || listData.includes('sk-live-secret')) fail('GET 列表泄露凭证');
  ok('GET 知识源列表不含凭证');

  // 5) 工作台群聊检索：走 SSE，验证研究员命中带出处
  const chat = await fetch(`${base}/api/chat`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: project, text: '查资料：修理铺 零件 当天完成' }),
  });
  const sse = await chat.text();
  if (chat.status !== 200 || !sse.includes('researcher') || !sse.includes('带出处') || !sse.includes('event: done')) fail(`检索 SSE 异常 ${sse.slice(0, 300)}`);
  ok('群聊检索命中：研究员带出处回复 + done 事件');

  const cards = await client.query('select source, source_ref, counter from idea_cards where project_id=$1', [project]);
  if (!cards.rows.some((r) => r.source === 'knowledge' && r.counter)) fail('检索命中未落成带反证的素材卡');
  ok('检索命中落库：source=knowledge、带出处与反证');

  // 6) DELETE 撤销：凭证清除、禁用
  const del = await fetch(`${base}/api/knowledge`, {
    method: 'DELETE', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ sourceId: apiData.source.id }),
  });
  if (del.status !== 200) fail('撤销失败');
  const cleared = await client.query('select credential, enabled from knowledge_sources where id=$1', [apiData.source.id]);
  if (cleared.rows[0].credential !== '' || cleared.rows[0].enabled !== false) fail('撤销后凭证未清除或未禁用');
  ok('DELETE 撤销：凭证清除且禁用');

  console.log('ALL PASS: P2 真实签名会话端到端抽验通过');
} finally {
  await client.query('delete from agent_tasks where project_id=$1', [project]);
  await client.query('delete from messages where project_id=$1', [project]);
  await client.query('delete from idea_cards where project_id=$1', [project]);
  await client.query('delete from knowledge_sources where project_id=$1', [project]);
  await client.query('delete from project_revisions where project_id=$1', [project]);
  await client.query('delete from projects where id=$1', [project]);
  await client.query('delete from users where id=$1', [owner]);
  await client.end();
  rmSync(dir, { recursive: true, force: true });
}
