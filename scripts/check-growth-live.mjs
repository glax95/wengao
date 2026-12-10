/**
 * 真实签名会话端到端抽验（P3）：用 lib/auth/token.ts 的真实签名发 cookie，
 * 走 HTTP 打开 DNA 页 → 重算画像 → 增长中心页 → 建档 → 补录指标 → 复盘降级
 * → 建单变量实验 → 多变量拒绝 → 越权会话访问拒绝。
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

const dir = mkdtempSync(path.join(tmpdir(), 'wg-p3-live-'));
const tokenFile = path.join(dir, 'token.mjs');
writeFileSync(tokenFile, ts.transpileModule(readFileSync('lib/auth/token.ts', 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText);

const owner = crypto.randomUUID();
const other = crypto.randomUUID();
const project = crypto.randomUUID();
const client = new Client({ connectionString: dbUrl });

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
  const otherCookie = await signCookie(other);

  await client.connect();
  for (const o of [owner, other]) await client.query('insert into users (id, created_at) values ($1, now())', [o]);
  await client.query(
    'insert into projects (id,owner_id,title,premise,reader,promise,model_type,framework_name,framework_parts,boundary,created_at,updated_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())',
    [project, owner, 'P3抽验', '命题', '读者', '承诺', '方法', '恢复术', JSON.stringify(['分类', '确认', '交付']), '条件'],
  );

  // 1) DNA 页与增长中心页真实会话可达
  const dnaPage = await fetch(`${base}/studio/${project}/dna`, { headers: { cookie }, redirect: 'manual' });
  const dnaHtml = await dnaPage.text();
  if (dnaPage.status !== 200 || !dnaHtml.includes('写作 DNA')) fail(`DNA 页异常 status=${dnaPage.status}`);
  const growthPage = await fetch(`${base}/studio/${project}/growth`, { headers: { cookie }, redirect: 'manual' });
  const growthHtml = await growthPage.text();
  if (growthPage.status !== 200 || !growthHtml.includes('作品增长中心')) fail(`增长页异常 status=${growthPage.status}`);
  ok('DNA 页与作品增长中心页在真实签名会话下可达');

  // 2) DNA 重算：空正文项目返回空档，不编造
  const dnaPost = await fetch(`${base}/api/dna`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: project }),
  });
  const dnaData = await dnaPost.json();
  if (dnaPost.status !== 200 || !dnaData.profile || !dnaData.profile.evidence) fail('DNA 重算接口异常');
  const sample = dnaData.sampleCount;
  if (sample !== 0) fail(`空正文项目 sampleCount 应为 0，实为 ${sample}`);
  ok('DNA 重算：空正文返回空档、不臆测画像');

  // 3) 建档：摘要为客观统计
  const createRes = await fetch(`${base}/api/works`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: project }),
  });
  const createData = await createRes.json();
  if (createRes.status !== 201 || !createData.work || !createData.work.id) fail(`建档异常 ${JSON.stringify(createData)}`);
  const workId = createData.work.id;
  if (!createData.work.summary.includes('章') || !createData.work.summary.includes('字')) fail('建档摘要不是客观统计');
  ok('作品建档：客观统计摘要、HTTP 201');

  // 4) 补录真实指标（manual）
  const metricRes = await fetch(`${base}/api/works/${workId}`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ platform: '公众号', metric: '阅读量', value: '3200', source: 'manual' }),
  });
  if (metricRes.status !== 201) fail(`补录指标异常 status=${metricRes.status}`);
  const detailRes = await fetch(`${base}/api/works/${workId}`, { headers: { cookie } });
  const detail = await detailRes.json();
  if (!detail.metrics || detail.metrics.length !== 1 || detail.metrics[0].value !== '3200') fail('补录指标未落库');
  ok('指标补录：manual 落库、详情可读回');

  // 5) 复盘：真实 HTTP 下模型未配置应降级为数据摘要，含真实数字、不冒充 AI
  const retroRes = await fetch(`${base}/api/works/${workId}/retrospective`, { method: 'POST', headers: { cookie } });
  const retro = await retroRes.json();
  if (retroRes.status !== 200 || typeof retro.retrospective !== 'string') fail(`复盘异常 ${JSON.stringify(retro)}`);
  if (!retro.retrospective.includes('3200')) fail('复盘摘要未含真实补录数字');
  if (retro.degraded !== true || !retro.retrospective.includes('未生成 AI 分析')) fail('模型未接入时应降级且不冒充 AI 分析');
  ok('AI 复盘降级：只用真实数字、不冒充 AI 分析');

  // 6) 建单变量实验；多变量（中文无空格）被拒
  const expRes = await fetch(`${base}/api/works/${workId}/experiments`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ hypothesis: '换标题提升点击', variable: '标题' }),
  });
  if (expRes.status !== 201) fail(`建实验异常 status=${expRes.status}`);
  const badExp = await fetch(`${base}/api/works/${workId}/experiments`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ hypothesis: '同时换', variable: '标题和开头' }),
  });
  if (badExp.status !== 400) fail(`多变量实验应被拒，实为 ${badExp.status}`);
  ok('增长实验：单变量建立成功、中文多变量被拒');

  // 7) 越权：他人会话不可读这件作品、不可补录
  const otherDetail = await fetch(`${base}/api/works/${workId}`, { headers: { cookie: otherCookie }, redirect: 'manual' });
  if (otherDetail.status !== 404) fail(`他人会话读作品应 404，实为 ${otherDetail.status}`);
  const otherMetric = await fetch(`${base}/api/works/${workId}`, {
    method: 'POST', headers: { cookie: otherCookie, 'content-type': 'application/json' },
    body: JSON.stringify({ platform: 'x', metric: 'y', value: '1', source: 'manual' }),
  });
  if (otherMetric.status !== 404) fail(`他人会话补录应 404，实为 ${otherMetric.status}`);
  ok('越权拒绝：他人会话不可读、不可补录');

  console.log('ALL PASS: P3 真实签名会话端到端抽验通过');
} finally {
  await client.query('delete from growth_experiments where work_id in (select id from works where owner_id=$1)', [owner]);
  await client.query('delete from work_metrics where owner_id=$1', [owner]);
  await client.query('delete from works where owner_id=$1', [owner]);
  await client.query('delete from idea_cards where owner_id=$1', [owner]);
  await client.query('delete from style_profiles where owner_id=$1', [owner]);
  await client.query('delete from projects where id=$1', [project]);
  for (const o of [owner, other]) await client.query('delete from users where id=$1', [o]);
  await client.end();
  rmSync(dir, { recursive: true, force: true });
}
