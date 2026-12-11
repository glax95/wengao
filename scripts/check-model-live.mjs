/**
 * 真实模型端到端冒烟（接入自备 Key 后运行）。
 *
 * 与既有回归的关键区别：全程不注入 fetchImpl，走真实 DNS 解析 + 真实 pinnedFetch +
 * 真实外网请求（上轮修复的 ERR_INVALID_IP_ADDRESS 致命路径只有这样才能验证）。
 *
 * 只输出脱敏信息，绝不打印 apiKey / token / 完整正文密钥。测试落库用临时 project，
 * 测完精确清理，不污染真实作者数据。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim().replace(/^["']|["']$/g, '');
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
// 解密自备 Key 需要 SESSION_SECRET 派生密钥，与服务端运行时一致
const sessionSecret = envText.match(/^SESSION_SECRET=(.*)$/m)?.[1]?.trim().replace(/^["']|["']$/g, '');
if (sessionSecret) process.env.SESSION_SECRET = sessionSecret;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const { resolveOwnerConfig } = await import('../lib/repo/llm-settings.ts');
const { chat } = await import('../lib/llm/client.ts');
const { runTurn } = await import('../lib/agent/orchestrator.ts');

let failures = 0;
const ok = (label, detail = '') => console.log(`PASS: ${label}${detail ? ' — ' + detail : ''}`);
const fail = (label, detail = '') => { failures++; console.error(`FAIL: ${label}${detail ? ' — ' + detail : ''}`); };
const assert = (cond, label, detail = '') => cond ? ok(label, detail) : fail(label, detail);

// 真实模型对末尾 TRACE 行遵循度偶有波动（check:p7-live 已记录同一现象）。
// 最多三次真实调用取一次带有效 trace 的草稿，不注入 fetch、不伪造正文；仍失败才判 FAIL。
const hasDraft = (result) => result.messages.some(
  (m) => m.agentRole === 'writing-editor' && m.content && Array.isArray(m.trace) && m.trace.length > 0,
);
async function draftWithRetry(input, attempts = 3) {
  let last;
  for (let i = 0; i < attempts; i += 1) {
    last = await runTurn(input);
    if (hasDraft(last)) return last;
  }
  return last;
}

const client = new pg.Client({ connectionString: dbUrl });
await client.connect();

const owner = crypto.randomUUID();
const project = crypto.randomUUID();
let realConfigOwner = null;

try {
  // 取真实接入配置（解密后的 config 只在内存里，不打印）
  const { rows: cfgRows } = await client.query('SELECT owner_id FROM llm_settings LIMIT 1');
  assert(cfgRows.length === 1, '检测到自备模型接入配置');
  realConfigOwner = cfgRows[0].owner_id;
  const config = await resolveOwnerConfig(realConfigOwner);
  assert(config !== null && config.apiKey.length > 0, '解密得到可用配置', `${config?.provider}/${config?.model}`);
  assert(!process.env.LLM_KEYLESS_ENDPOINT, '确认走自备 Key 通道（非免密钥）');

  // 用真实 owner 建一行 user，保证配置归属链完整（起草落库仍用临时 project + 显式 config）
  await client.query('insert into users (id, name, created_at) values ($1, $2, now()) on conflict do nothing', [owner, '真实模型冒烟']);
  await client.query(
    `insert into projects (id, owner_id, title, premise, reader, promise, model_type, framework_name, framework_parts, boundary, created_at, updated_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())`,
    [project, owner, '真实模型冒烟稿', '普通人的雨天观察', '普通读者', '把零散观察写成段落', '方法', '现象-机制-边界', JSON.stringify(['现象', '机制', '边界']), '不编造案例'],
  );

  // ---- 测试 1：裸 chat 真实网络调用（验证 pinnedFetch 修复）----
  const t0 = Date.now();
  let chatText = '';
  try {
    const res = await chat({
      config,
      messages: [
        { role: 'system', content: '你是写作助手。用一句话回答，不要多余解释。' },
        { role: 'user', content: '请用一句中文说明「先问现象再找机制」这句话的意思。' },
      ],
    });
    chatText = res.text ?? '';
  } catch (e) {
    fail('裸 chat 真实调用', `${e?.kind ?? e?.name}: ${String(e?.message ?? e).slice(0, 120)}`);
  }
  if (chatText) {
    const latency = Date.now() - t0;
    assert(chatText.length > 5, '裸 chat 真实调用拿到模型正文', `${latency}ms, ${chatText.length}字`);
    assert(!/reasoning|think/i.test(chatText.slice(0, 40)), '正文未混入 reasoning/thinking');
    assert(!chatText.includes(config.apiKey), '响应未泄漏密钥');
    console.log('  模型回答摘要:', chatText.slice(0, 90).replace(/\s+/g, ' '));
  }

  // ---- 测试 2：起草链路真实调用（预置 user 观点卡 → runTurn 起草 → 可溯源草稿）----
  // 先插一条作者观点卡，避免起草门禁因「无观点」提前追问
  await client.query(
    `insert into idea_cards (id, owner_id, project_id, tag, content, source, source_ref, supports, created_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,now())`,
    [crypto.randomUUID(), owner, project, '观点', '我见过一家修理铺雨天午后只进来三个人，说明先看具体现象比套用理论更重要。', 'user', '冒烟作者', '作者亲历'],
  );
  const t1 = Date.now();
  const turn = await draftWithRetry({ ownerId: owner, projectId: project, text: '把这条观点写成一段草稿', config });
  const latency1 = Date.now() - t1;
  assert(!turn.degraded, '起草链路未降级（真实模型调用成功）', `${latency1}ms, intent=${turn.intent}`);
  // 草稿以 role='agent' / agentRole='writing-editor' 落库（orchestrator.ts:283），不是 assistant
  const draftMsgs = turn.messages.filter((m) => m.agentRole === 'writing-editor' && m.content);
  assert(draftMsgs.length > 0, '起草角色产出消息', `writing-editor 消息 ${draftMsgs.length} 条`);
  const draftText = draftMsgs.map((m) => m.content).join('\n');
  const looksLikeDraft = draftText.length > 30
    && !/没有有效来源|没有给出可溯源|不落库|模型未配置|先说一两/.test(draftText);
  assert(looksLikeDraft, '起草产出真实正文（非降级/非闸门拦截话术）', `${draftText.length}字: ${draftText.slice(0, 70).replace(/\s+/g, ' ')}`);
  // filterDrafts 硬闸门要求 trace 非空；通过闸门的草稿消息必带 trace 字段
  const withTrace = draftMsgs.filter((m) => Array.isArray(m.trace) && m.trace.length > 0);
  assert(withTrace.length > 0, '落库草稿带非空 trace（通过来源闸门）', `${withTrace.length} 条带 trace`);

  // ---- 测试 3：审计落库核验（真实调用必留 llm_calls，含 promptHash，无明文密钥）----
  const { rows: calls } = await client.query(
    `SELECT status, prompt_hash, provider, model, latency_ms, error_kind
     FROM llm_calls WHERE owner_id=$1 AND project_id=$2 ORDER BY created_at DESC LIMIT 10`,
    [owner, project],
  );
  const success = calls.filter((c) => c.status === 'success');
  assert(success.length >= 1, 'llm_calls 落库含 success 审计', `${success.length} 条`);
  assert(success.every((c) => typeof c.prompt_hash === 'string' && c.prompt_hash.length >= 16), '审计含非空 promptHash');
  assert(success.every((c) => c.provider === 'custom' && c.model === 'deepseek-chat'), '审计记录真实 provider/model', `${success[0]?.provider}/${success[0]?.model}`);
  const { rows: leaks } = await client.query(
    `SELECT count(*)::int n FROM llm_calls WHERE owner_id=$1 AND prompt_hash ILIKE '%sk-%'`, [owner],
  );
  assert(leaks[0].n === 0, '审计表未写入任何疑似密钥文本');

  console.log('');
  console.log(failures === 0
    ? 'ALL PASS: 真实模型端到端冒烟通过（裸调用 + 起草链路 + 审计，真实网络/pinnedFetch）'
    : `${failures} 项失败`);
  process.exitCode = failures === 0 ? 0 : 1;
} catch (e) {
  console.error('FAIL: 测试脚本异常:', e?.stack ?? e);
  process.exitCode = 1;
} finally {
  // 精确清理临时测试数据（含真实 owner 仅用于本次冒烟的 user 行由 project 关联统一删）
  for (const table of ['llm_calls', 'idea_cards', 'messages', 'agent_tasks', 'agent_handoffs', 'writing_context_snapshots', 'project_revisions', 'projects']) {
    await client.query(`delete from ${table} where project_id=$1`, [project]).catch(() => {});
  }
  await client.query('delete from users where id=$1', [owner]).catch(() => {});
  await client.end();
}
