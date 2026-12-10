/**
 * LLM 统一接口真实回归：配置解析、端点归一、空正文拒绝、错误分类用注入 fetch，
 * 配额计数用真实数据库。不打真实网络，不硬编码任何密钥。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const {
  resolveConfig, isConfigured, endpointOf, chat, LLMError, isRetryable, DEFAULT_MODEL,
} = await import('../lib/llm/client.ts');
const { quotaStatus, consumeQuota, visibleUsage, DEFAULT_DAILY_LIMIT } = await import('../lib/llm/quota.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}
async function mustThrow(fn, msg) {
  let threw = false;
  try { await fn(); } catch { threw = true; }
  assert(threw, msg);
}

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body), json: async () => body };
}

const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();

try {
  await client.connect();
  await client.query('insert into users (id, created_at) values ($1, now())', [owner]);

  // 1) 配置解析：什么都不填 → 未配置；只填模型名 → 未配置；环境变量齐全 → keyless；自带齐全 → custom
  const emptyEnv = {};
  assert(resolveConfig({ env: emptyEnv }) === null, '无环境变量应未配置');
  assert(resolveConfig({ model: 'x', env: emptyEnv }) === null, '只填模型名应未配置（不伪造可用）');
  const keyless = resolveConfig({ env: { LLM_KEYLESS_ENDPOINT: 'https://gw.example/v1', LLM_KEYLESS_TOKEN: 't' } });
  assert(keyless?.provider === 'keyless' && keyless.model === DEFAULT_MODEL, '环境变量齐全应为 keyless 且用默认模型');
  const custom = resolveConfig({ baseUrl: 'https://my.example/v1', apiKey: 'sk-x', model: 'm1', env: emptyEnv });
  assert(custom?.provider === 'custom' && custom.model === 'm1', '自带齐全应为 custom');
  assert(isConfigured(custom) && !isConfigured(null), '配置判定应准确');
  ok('配置解析：默认 keyless、自备优先、缺配置不伪造');

  // 2) 端点归一
  assert(endpointOf('https://x/v1') === 'https://x/v1/chat/completions', '端点补 chat/completions');
  assert(endpointOf('https://x/v1/chat/completions') === 'https://x/v1/chat/completions', '完整端点不重复补');
  assert(endpointOf('https://x/api/v3') === 'https://x/api/v3/chat/completions', 'api/v3 端点归一');
  ok('端点归一正确');

  // 3) 正常对话 + 空正文拒绝
  const cfg = resolveConfig({ baseUrl: 'https://my.example/v1', apiKey: 'sk-x', env: {} });
  const goodFetch = async () => jsonResponse({ choices: [{ message: { content: '这是一段正文。' } }], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } });
  const res = await chat({ config: cfg, messages: [{ role: 'user', content: 'hi' }], fetchImpl: goodFetch });
  assert(res.text === '这是一段正文。' && res.usage?.totalTokens === 8, '应返回正文与用量');
  const emptyFetch = async () => jsonResponse({ choices: [{ message: { content: '' } }] });
  let emptyErr;
  try { await chat({ config: cfg, messages: [{ role: 'user', content: 'hi' }], fetchImpl: emptyFetch }); }
  catch (e) { emptyErr = e; }
  assert(emptyErr instanceof LLMError && emptyErr.kind === 'empty', '空正文必须抛 empty，不返回空串');
  const reasoningFetch = async () => jsonResponse({ choices: [{ message: { content: '', reasoning_content: '思考过程不是正文' } }] });
  await mustThrow(
    () => chat({ config: cfg, messages: [{ role: 'user', content: 'hi' }], fetchImpl: reasoningFetch }),
    '思考过程不得当作正文发布',
  );
  ok('正常对话、空正文与思考过程均正确处理');

  // 4) 错误分类与可重试判定
  const rateFetch = async () => jsonResponse({ error: { message: 'rate limited' } }, 429);
  let rateErr;
  try { await chat({ config: cfg, messages: [{ role: 'user', content: 'hi' }], fetchImpl: rateFetch }); }
  catch (e) { rateErr = e; }
  assert(rateErr?.kind === 'rate' && isRetryable('rate'), '429 应分类为 rate 且可重试');
  const authFetch = async () => jsonResponse({ error: { message: 'bad key' } }, 401);
  let authErr;
  try { await chat({ config: cfg, messages: [{ role: 'user', content: 'hi' }], fetchImpl: authFetch }); }
  catch (e) { authErr = e; }
  assert(authErr?.kind === 'auth' && !isRetryable('auth'), '401 应分类为 auth 且不可重试');
  await mustThrow(
    () => chat({ config: null, messages: [{ role: 'user', content: 'hi' }], fetchImpl: goodFetch }),
    '未配置必须拒绝调用（不得假装有 AI）',
  );
  // 预 abort 不发请求；reasoning 数组不混入正文
  const preAbort = new AbortController();
  preAbort.abort();
  let preAbortErr;
  try { await chat({ config: cfg, messages: [{ role: 'user', content: 'hi' }], signal: preAbort.signal, fetchImpl: goodFetch }); }
  catch (e) { preAbortErr = e; }
  assert(preAbortErr?.kind === 'aborted', '调用前已取消应拒绝');
  const mixedFetch = async () => jsonResponse({ choices: [{ message: { content: [
    { type: 'reasoning', text: '思考过程' },
    { type: 'text', text: '正文一句话。' },
  ] } }] });
  const mixed = await chat({ config: cfg, messages: [{ role: 'user', content: 'hi' }], fetchImpl: mixedFetch });
  assert(mixed.text === '正文一句话。' && !mixed.text.includes('思考过程'), 'reasoning 片段不得混入正文');
  ok('错误分类、可重试判定、未配置拒绝、预取消与 reasoning 隔离正确');

  // 5) 配额：默认 50 次、计数递增、自备 Key 不限额
  const s0 = await quotaStatus(owner, 'keyless');
  assert(s0.used === 0 && s0.dailyLimit === DEFAULT_DAILY_LIMIT && s0.allowed, '初始配额应为 0/50 且允许');
  // 并发占用两次：条件自增应恰好 +2，不多不少（不超发、不漏计）
  await Promise.all([consumeQuota(owner, 'keyless'), consumeQuota(owner, 'keyless')]);
  const s1 = await quotaStatus(owner, 'keyless');
  assert(s1.used === 2, `并发两次后用量应为 2，实测 ${s1.used}`);
  await client.query('update llm_quotas set used=$1 where owner_id=$2', [s1.dailyLimit, owner]);
  const full = await quotaStatus(owner, 'keyless');
  assert(!full.allowed && full.reason?.includes('额度'), '用尽后应提示额度用完');
  const afterFull = await consumeQuota(owner, 'keyless');
  assert(afterFull.used === s1.dailyLimit, '用尽后不应超发');
  const customStatus = await consumeQuota(owner, 'custom');
  assert(customStatus.allowed && customStatus.dailyLimit === 0, '自备 Key 不限额');
  const usageText = await visibleUsage(owner, 'custom');
  assert(usageText.includes('不限额'), '自带 Key 用量文案应标注不限额');
  ok('配额计数、用尽拒绝、自备 Key 不限额正确');

  console.log('ALL PASS: LLM 统一接口真实回归通过');
} finally {
  await client.query('delete from llm_quotas where owner_id=$1', [owner]);
  await client.query('delete from users where id=$1', [owner]);
  await client.end();
}
