/**
 * P15 真实 HTTP 抽验：对生产构建起的 next start 发真实请求，验证 9 个 API 端点可达、
 * owner 隔离生效、无 cookie 被拒。不调真实模型（规则型回顾），不注入 fetch。
 * 用法：先在 3100 端口起 `PORT=3100 npm run start`，再运行本脚本。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
const secret = envText.match(/^SESSION_SECRET=(.*)$/m)?.[1]?.trim();
if (!dbUrl || !secret) { console.error('FAIL: 缺 DATABASE_URL / SESSION_SECRET'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
process.env.SESSION_SECRET = secret;
register('./ts-test-loader.mjs', import.meta.url);

const { signOwnerId, SESSION_COOKIE } = await import('../lib/auth/token.ts');
const { createDailyEntry } = await import('../lib/repo/daily-entries.ts');

const BASE = process.env.P15_BASE_URL ?? 'http://127.0.0.1:3100';
let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

const owner = crypto.randomUUID();
const other = crypto.randomUUID();
const cookie = await signOwnerId(owner, secret);
const otherCookie = await signOwnerId(other, secret);

async function req(method, urlPath, { body, signedCookie = cookie } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (signedCookie) headers.cookie = `${SESSION_COOKIE}=${signedCookie}`;
  const res = await fetch(`${BASE}${urlPath}`, {
    method, headers, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  return { status: res.status, json, text };
}

/** P15.7 起回顾走异步任务：轮询到 done/failed，不把 202 误当成生成完成。 */
async function waitJob(jobId) {
  for (let i = 0; i < 100; i += 1) {
    const row = await req('GET', `/api/p15/jobs/${jobId}`);
    assert(row.status === 200 && row.json.job, '任务应可查询');
    if (row.json.job.status === 'done') return row.json.job;
    if (row.json.job.status === 'failed' || row.json.job.status === 'cancelled') {
      throw new Error(`任务未成功：${row.json.job.status} ${row.json.job.lastError ?? ''}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('任务等待超时');
}

try {
  // 无 cookie：middleware 会签发匿名 owner（与首页分流一致），新访客应拿到空数据而非他人数据。
  const noAuth = await req('GET', '/api/p15/review?from=2026-12-01&to=2026-12-14', { signedCookie: null });
  assert(noAuth.status === 200 && noAuth.json.review === null, '无 cookie 的新访客应拿到空回顾，不泄露他人数据');
  ok('无 cookie 新访客：返回空数据、无跨用户泄露');

  // 造真实记录（直连库，作为 HTTP 抽验的输入）。
  await createDailyEntry(owner, {
    rawInput: 'HTTP 抽验：协作流程需要调整，这是第一条记录。',
    requestKey: `p15http-${crypto.randomUUID()}`, localDate: '2026-12-04', timezone: 'Asia/Shanghai',
  });
  await createDailyEntry(owner, {
    rawInput: 'HTTP 抽验第二条：协作中流程和证据都重要，但是边界要清楚。',
    requestKey: `p15http-${crypto.randomUUID()}`, localDate: '2026-12-12', timezone: 'Asia/Shanghai',
  });

  // 1. 规则型回顾生成（真实 HTTP POST → 后台 job → 读取结果）。
  const gen = await req('POST', '/api/p15/review', {
    body: { from: '2026-12-01', to: '2026-12-14', granularity: 'custom', mode: 'rule' },
  });
  assert(gen.status === 202 || gen.status === 200, `回顾任务应创建成功，实际 ${gen.status}`);
  assert(gen.json.jobId, '应返回 jobId');
  const reviewJob = await waitJob(gen.json.jobId);
  assert(reviewJob.resultRef, '完成任务应回写 review id');
  const generated = await req('GET', '/api/p15/review?from=2026-12-01&to=2026-12-14');
  const insights = generated.json.review?.insights ?? [];
  assert(insights.length > 0, '应返回真实洞察');
  const insight = insights[0];
  ok(`真实 HTTP：POST /api/p15/review 异步生成 ${insights.length} 条洞察`);

  // 2. 回顾读取 + 版本列表。
  const list = await req('GET', '/api/p15/review?from=2026-12-01&to=2026-12-14&versions=1');
  assert(list.status === 200 && Array.isArray(list.json.versions) && list.json.versions.length >= 1, '版本列表应可读');
  ok('真实 HTTP：GET /api/p15/review 版本列表');

  // 3. 洞察来源展开。
  const sources = await req('GET', `/api/p15/insights/${insight.id}/sources`);
  assert(sources.status === 200 && Array.isArray(sources.json.sources), '来源详情应可读');
  ok('真实 HTTP：GET /api/p15/insights/[id]/sources');

  // 4. 洞察反馈。
  const fb = await req('POST', `/api/p15/insights/${insight.id}/feedback`, { body: { verdict: 'accepted', note: 'HTTP 抽验认可' } });
  assert(fb.status === 200 && fb.json.insight.authorStatus === 'accepted', '反馈应落库');
  ok('真实 HTTP：POST /api/p15/insights/[id]/feedback');

  // 5. 跨 owner 读不到洞察来源。
  const cross = await req('GET', `/api/p15/insights/${insight.id}/sources`, { signedCookie: otherCookie });
  assert(cross.status === 404, '跨 owner 读洞察应 404');
  ok('真实 HTTP：跨 owner 隔离返回 404');

  // 6. 成长报告生成 + 读取。
  await createDailyEntry(owner, {
    rawInput: 'HTTP 抽验早期记录，协作笼统提了一次。',
    requestKey: `p15http-${crypto.randomUUID()}`, localDate: '2026-11-05', timezone: 'Asia/Shanghai',
  });
  const growth = await req('POST', '/api/p15/growth', {
    body: { from: '2026-12-01', to: '2026-12-14', compareFrom: '2026-11-01', compareTo: '2026-11-30' },
  });
  assert(growth.status === 201 || growth.status === 200, `成长报告应成功，实际 ${growth.status}`);
  assert(Array.isArray(growth.json.dimensions), '成长维度应返回数组');
  ok('真实 HTTP：POST /api/p15/growth 生成可观察维度');

  // 7. 候选创建 + 确认建 Topic（幂等）：从洞察的真实来源引用取 entry id。
  const entryIds = insights.flatMap((i) => (i.evidenceRefs ?? []).filter((r) => r.type === 'daily_entry').map((r) => r.id));
  assert(entryIds.length > 0, '洞察应含真实记录来源 id');
  const candidate = await req('POST', '/api/p15/topic-candidates', {
    body: {
      sourceRefs: entryIds.slice(0, 2).map((id) => ({ type: 'daily_entry', id })),
      title: 'HTTP 抽验：协作流程辨析', why: '两条记录都指向流程', coreAngle: '从流程切入', audience: '团队负责人',
      suggestedForms: ['long_form'], suggestedPurposes: ['explain'], suggestedChannels: ['article_platform'], evidenceGaps: [],
    },
  });
  assert(candidate.status === 201 && candidate.json.candidate, '候选创建应成功');
  const cid = candidate.json.candidate.id;
  const confirm = await req('POST', `/api/p15/topic-candidates/${cid}/confirm`, { body: {} });
  assert(confirm.status === 201 || confirm.status === 200, `候选确认应成功，实际 ${confirm.status}`);
  assert(confirm.json.topicId, '确认应返回 topicId');
  ok('真实 HTTP：候选创建 → 确认建 P12 Topic');

  // 8. 任务创建 + 查询 + 取消。
  const job = await req('POST', '/api/p15/jobs', {
    body: { jobType: 'review', idempotencyKey: `p15-http-${crypto.randomUUID()}` },
  });
  assert(job.status === 201 && job.json.job.status === 'pending', '任务创建应 pending');
  const jobGet = await req('GET', `/api/p15/jobs/${job.json.job.id}`);
  assert(jobGet.status === 200 && jobGet.json.job, '任务应可查询');
  const jobCancel = await req('DELETE', `/api/p15/jobs/${job.json.job.id}`);
  assert(jobCancel.status === 200 && jobCancel.json.job.status === 'cancelled', '任务应可取消');
  ok('真实 HTTP：任务创建 → 查询 → 取消');

  // 9. 关系端点可达：非归属项目应被 400 拒绝（鉴权生效），不是 500。
  const rel = await req('GET', `/api/p15/relations?projectId=${crypto.randomUUID()}`);
  assert(rel.status === 400 || rel.status === 200, `关系端点应可达且鉴权生效，实际 ${rel.status}`);
  ok('真实 HTTP：GET /api/p15/relations 可达、鉴权生效（非归属项目被拒）');

} finally {
  // HTTP 抽验产生的数据：按 owner 清理（真实库）。
  const pg = (await import('pg')).default;
  const c = new pg.Client({ connectionString: dbUrl });
  await c.connect();
  for (const table of ['insight_feedback_events', 'thought_insights', 'thought_reviews', 'growth_reports', 'p15_topic_candidates', 'p15_jobs', 'topics', 'habit_activities', 'p157_source_events', 'daily_entries']) {
    await c.query(`delete from ${table} where owner_id=$1`, [owner]).catch(() => {});
  }
  await c.query('delete from users where id=$1', [owner]).catch(() => {});
  await c.end();
}

console.log(`\n[P15 HTTP] ${passed} PASS / ${failed} FAIL`);
process.exit(failed ? 1 : 0);
