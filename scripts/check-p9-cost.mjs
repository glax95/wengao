/**
 * P9.6 角色调用与成本治理回归（纯函数 + 真库，不调真实模型）。
 * 覆盖：按需调用（无关任务零调用）、降级不伪造、角色 I/O 契约、
 *       成本按角色聚合、owner 隔离、不编造金额。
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
const { applyP9Migrations } = await import('./p9-migrate.mjs');
const { ROLE_CONTRACTS, roleForPurpose, shouldInvokeModel } = await import('../lib/agent/roles.ts');
const { aggregateRoleCosts, tokensFromUsage, estimateTokensFromText } = await import('../lib/agent/cost.ts');
const { roleCostSummary } = await import('../lib/repo/cost.ts');
const { AGENT_ROLES } = await import('../lib/agent/types.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

// 1) 每个角色都有 I/O Schema、调用条件、降级与预算
for (const role of AGENT_ROLES) {
  const c = ROLE_CONTRACTS[role];
  assert(c && c.inputSchema && c.outputSchema && c.callCondition && c.fallback, `${role} 缺 I/O Schema 或降级约定`);
  assert(c.budget.maxCallsPerTurn >= 0 && c.budget.maxTokens >= 0, `${role} 缺成本预算`);
  assert(/确定性|不冒充|不伪造|不产出|不落库|如实/.test(c.fallback), `${role} 降级说明可能冒充模型产出`);
}
ok('六角色契约：I/O Schema / 调用条件 / 诚实降级 / 预算齐全');

// 2) 确定性角色不额外调模型；未知用途回主编且不触发调用
assert(roleForPurpose('research') === 'researcher' && roleForPurpose('anything-else') === 'editor-in-chief', '用途映射：未知用途回主编');
assert(ROLE_CONTRACTS['editor-in-chief'].modelCapable === false, '主编不承担模型调用');
assert(ROLE_CONTRACTS.researcher.modelCapable === false, '研究员用确定性检索，不调模型');
for (const purpose of ['default', 'research', 'anything-else']) {
  assert(shouldInvokeModel({ purpose, configured: true, level: 'L4', hasMaterial: true }) === false, `${purpose} 不应触发模型`);
}
assert(shouldInvokeModel({ purpose: 'draft', configured: true, level: 'L2', hasMaterial: true }) === true, '起草在有素材且允许等级时触发模型');
assert(shouldInvokeModel({ purpose: 'draft', configured: true, level: 'L2', hasMaterial: false }) === false, '无素材不调模型');
assert(shouldInvokeModel({ purpose: 'draft', configured: false, level: 'L2', hasMaterial: true }) === false, '未配置不调模型');
assert(shouldInvokeModel({ purpose: 'draft', configured: true, level: 'L2', hasMaterial: true, callsUsedThisTurn: 1 }) === false, '超出每轮预算不调模型');
ok('按需调用：无关任务零调用 / 无素材零调用 / 预算封顶');

// 3) token 口径：真实 usage 优先，估算只作无 usage 下界，不产金额
assert(tokensFromUsage({ total_tokens: 321, prompt_tokens: 200, completion_tokens: 121 }) === 321, '优先取 total_tokens');
assert(tokensFromUsage({ prompt_tokens: 12, completion_tokens: 8 }) === 20, '无 total 时用 prompt+completion');
assert(tokensFromUsage(null) === 0, '无 usage 返回 0，不猜测');
assert(estimateTokensFromText('这是一段中文') === 6 && estimateTokensFromText('abcd') === 1, '估算口径确定');
const agg = aggregateRoleCosts([
  { agentRole: 'writing-editor', status: 'success', tokenEstimate: 120, latencyMs: 900, provider: 'keyless', model: 'm' },
  { agentRole: 'writing-editor', status: 'call_failed', tokenEstimate: 0, latencyMs: 100, provider: 'keyless', model: 'm' },
  { agentRole: null, status: 'success', tokenEstimate: 30, latencyMs: 50, provider: 'custom', model: 'x' },
]);
assert(agg[0].role === 'writing-editor' && agg[0].calls === 2 && agg[0].success === 1 && agg[0].tokens === 120, '按角色聚合次数/成功/token');
assert(agg.some((r) => r.role === '未标注角色'), '旧行无角色不丢失，标为未标注');
assert(!JSON.stringify(agg).match(/¥|\$|costAmount|amount/), '聚合结果不含金额字段，不编造费用');
ok('成本口径：真实 token + 估算分离 / 无金额 / 旧行兼容');

// 4) 真库：按角色统计、owner 隔离、时间过滤
const client = new pg.Client({ connectionString: dbUrl });
await client.connect();
await applyP9Migrations(client);
const owner = crypto.randomUUID();
const attacker = crypto.randomUUID();
const project = crypto.randomUUID();

try {
  await client.query('insert into users (id) values ($1),($2)', [owner, attacker]);
  await client.query('insert into projects (id, owner_id, title) values ($1,$2,$3)', [project, owner, 'P9成本测试']);
  await client.query(
    `insert into llm_calls (owner_id, project_id, purpose, provider, model, prompt_hash, status, token_estimate, agent_role, prompt_version, latency_ms, created_at)
     values ($1,$2,'draft','keyless','m','h1','success',120,'writing-editor','draft-v2-p9',900, now()),
            ($1,$2,'review-model','keyless','m','h2','call_failed',0,'critical-editor','review-v1-p9',100, now())`,
    [owner, project],
  );
  await client.query(
    `insert into llm_calls (owner_id, project_id, purpose, provider, model, prompt_hash, status, token_estimate, agent_role)
     values ($1,$2,'draft','custom','x','h3','success',999,'writing-editor')`,
    [attacker, project],
  );

  const summary = await roleCostSummary(owner, { projectId: project });
  const writing = summary.find((r) => r.role === 'writing-editor');
  assert(writing && writing.calls === 1 && writing.tokens === 120, '真实统计：写作编辑一次成功调用 120 token');
  assert(summary.find((r) => r.role === 'critical-editor')?.failed === 1, '失败调用计入失败次数，不算成功');
  assert(!summary.some((r) => r.tokens === 999), '跨 owner 调用不进入统计');
  let crossOwnerBlocked = false;
  try { await roleCostSummary(attacker, { projectId: project }); } catch { crossOwnerBlocked = true; }
  assert(crossOwnerBlocked, '跨 owner 指定项目统计被拒，不泄露他人项目成本');
  const attackerAll = await roleCostSummary(attacker, { from: new Date('2020-01-01T00:00:00Z') });
  assert(attackerAll.length === 1 && attackerAll[0].tokens === 999, 'owner 级统计只含自己的调用，不含他人数据');
  const future = await roleCostSummary(owner, { projectId: project, from: new Date(Date.now() + 86400000) });
  assert(future.length === 0, '时间过滤生效');
  ok('真库统计：角色聚合 / owner 隔离 / 时间过滤 / 无金额');

  console.log('ALL PASS: P9.6 角色调用与成本治理回归通过');
} finally {
  await client.query('delete from llm_calls where project_id=$1', [project]);
  await client.query('delete from projects where owner_id=$1', [owner]);
  for (const o of [owner, attacker]) await client.query('delete from users where id=$1', [o]);
  await client.end();
}
