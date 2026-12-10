/**
 * P4 打磨真实签名会话端到端抽验。
 * 用 lib/auth/token.ts 真签名发 cookie → 设置页可达 + 首屏偏好脚本存在
 * → loadSettings 经 Server Action 不可直接 HTTP 调，改走仓储直验密文不外泄
 * → 指标文件导入 API（真落库，source=file）→ 实验 PATCH 跨作品拒绝。
 * 只读写自己创建的数据，结束清理；不用测试后门、不硬编码密钥。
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

const dir = mkdtempSync(path.join(tmpdir(), 'wg-p4-live-'));
const tokenFile = path.join(dir, 'token.mjs');
writeFileSync(tokenFile, ts.transpileModule(readFileSync('lib/auth/token.ts', 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText);

const owner = crypto.randomUUID();
const client = new Client({ connectionString: dbUrl });
const project = crypto.randomUUID();
const workA = crypto.randomUUID();
const workB = crypto.randomUUID();

async function signCookie(ownerId) {
  const previousEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const token = await import(pathToFileURL(tokenFile).href + `?v=${Math.random()}`);
  const value = await token.signOwnerId(ownerId, secret);
  process.env.NODE_ENV = previousEnv;
  return `wg_author=${value}`;
}

try {
  const cookie = await signCookie(owner);
  await client.connect();
  await client.query('insert into users (id, created_at) values ($1, now())', [owner]);
  await client.query(
    'insert into projects (id,owner_id,title,premise,reader,promise,model_type,framework_name,framework_parts,boundary,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
    [project, owner, 'P4抽验', '命题', '读者', '承诺', '方法', '恢复术', JSON.stringify(['分类']), '条件'],
  );
  for (const w of [workA, workB]) {
    await client.query(
      'insert into works (id,owner_id,project_id,title,summary,created_at) values ($1,$2,$3,$4,$5,now())',
      [w, owner, project, `作品${w === workA ? 'A' : 'B'}`, '摘要'],
    );
  }

  // 1) 设置页真实签名可达，且首屏脚本含双主题与字号（防闪烁）
  const page = await fetch(`${base}/settings`, { headers: { cookie }, redirect: 'manual' });
  const html = await page.text();
  if (page.status !== 200) fail(`设置页不可达：${page.status}`);
  if (!html.includes('data-theme') || !html.includes('prefers-color-scheme')) fail('首屏偏好脚本缺失');
  if (!html.includes('黑白双主题') && !html.includes('外观与可读性')) fail('设置页内容缺失');
  ok('真实会话打开设置页，双主题首屏脚本就位');

  // 2) 模型配置仓储：密文落库，安全视图不含明文/密文
  process.env.DATABASE_URL = dbUrl;
  process.env.SESSION_SECRET = secret;
  registerLoader();
  const { saveLlmSettings, getLlmSettingsView, clearLlmSettings, resolveOwnerConfig } =
    await import('../lib/repo/llm-settings.ts');
  const plainKey = 'sk-p4-live-secret-should-never-appear';
  const view = await saveLlmSettings(owner, { baseUrl: 'https://api.example.com/v1', model: 'test-model', apiKey: plainKey });
  if (!view.hasKey) fail('保存后视图应显示已配置');
  if (JSON.stringify(view).includes(plainKey) || JSON.stringify(view).includes('apiKeyEncrypted')) fail('安全视图泄露密钥或密文字段');
  const { rows } = await client.query('select api_key_encrypted from llm_settings where owner_id = $1', [owner]);
  if (!rows[0]?.api_key_encrypted || rows[0].api_key_encrypted.includes(plainKey)) fail('密钥未以密文落库');
  const config = await resolveOwnerConfig(owner);
  if (!config || config.provider !== 'custom' || config.apiKey !== plainKey) fail('自定义配置解析失败');
  ok('自备 Key 服务端加密、视图不外泄、配置可解析');
  await clearLlmSettings(owner);
  if ((await getLlmSettingsView(owner)).hasKey) fail('清除后仍显示已配置');

  // 3) 指标文件导入：真落库，source=file
  const importRes = await fetch(`${base}/api/works/${workA}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ action: 'import', format: 'csv', text: 'platform,metric,value\n公众号,阅读量,4321' }),
  });
  const importBody = await importRes.json();
  if (importRes.status !== 201 || importBody.imported !== 1) fail(`导入失败：${JSON.stringify(importBody)}`);
  const { rows: metricRows } = await client.query('select source, value from work_metrics where work_id = $1', [workA]);
  if (metricRows[0]?.source !== 'file' || metricRows[0]?.value !== '4321') fail('导入指标来源或数值不对');
  ok('CSV 文件导入真落库，来源标记 file');

  // 4) 实验 PATCH 跨作品拒绝：A 路径不能改 B 作品的实验
  const expRes = await fetch(`${base}/api/works/${workA}/experiments`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ hypothesis: '改标题提升打开率', variable: '标题' }),
  });
  const expBody = await expRes.json();
  if (expRes.status !== 201) fail(`建实验失败：${JSON.stringify(expBody)}`);
  const wrongRes = await fetch(`${base}/api/works/${workB}/experiments`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ experimentId: expBody.experiment.id, status: 'done' }),
  });
  if (wrongRes.status !== 404) fail(`跨作品改实验应 404，实得 ${wrongRes.status}`);
  ok('实验 PATCH 校验 workId 归属，跨作品被拒');

  console.log('check:polish:live 全部通过');
} finally {
  await client.query('delete from work_metrics where work_id = $1', [workA]);
  await client.query('delete from growth_experiments where work_id = $1', [workA]);
  await client.query('delete from llm_settings where owner_id = $1', [owner]);
  await client.query('delete from works where id in (select unnest($1::uuid[]))', [[workA, workB]]);
  await client.query('delete from projects where id = $1', [project]);
  await client.query('delete from users where id = $1', [owner]);
  await client.end();
  rmSync(dir, { recursive: true, force: true });
}

function registerLoader() {
  // ts-test-loader 只需注册一次；resolveOwnerConfig 依赖 server-only 之外的纯 TS 模块。
  const { register } = require('node:module');
  register('./ts-test-loader.mjs', import.meta.url);
}
