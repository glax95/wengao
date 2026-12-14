/**
 * P15.7 真实 HTTP 抽验：对 next start 生产构建发请求。
 *
 * 验证两个新页面、异步回顾、主动发现、候选详情/修改/转正式选题、
 * owner 隔离与任务状态查询。不注入 fetch、不调真实模型（规则模式）。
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
const { addKnowledgeSource } = await import('../lib/repo/conversation.ts');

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
  try { json = JSON.parse(text); } catch { /* 页面是 HTML */ }
  return { status: res.status, json, text };
}

async function waitJob(jobId) {
  for (let i = 0; i < 100; i += 1) {
    const row = await req('GET', `/api/p15/jobs/${jobId}`);
    assert(row.status === 200 && row.json.job, '任务应可查询');
    const job = row.json.job;
    if (job.status === 'done') return job;
    if (job.status === 'failed' || job.status === 'cancelled') {
      throw new Error(`任务未成功：${job.status} ${job.lastError ?? ''}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('任务等待超时');
}

try {
  /* ---------- 页面入口 ---------- */
  const retroPage = await req('GET', '/retrospective');
  assert(retroPage.status === 200 && retroPage.text.includes('思想复盘'), '思想复盘页应可达');
  const radarPage = await req('GET', '/topic-radar');
  assert(radarPage.status === 200 && radarPage.text.includes('AI 选题库'), 'AI 选题库页应可达');
  ok('真实 HTTP：/retrospective 与 /topic-radar 两个产品入口可达');

  /* ---------- 造真实授权素材 ---------- */
  await createDailyEntry(owner, {
    rawInput: '协作机制的流程一直不顺，我经历过返工，这说明流程需要重做。',
    requestKey: `p157http-e1-${crypto.randomUUID()}`, localDate: '2026-12-02', timezone: 'Asia/Shanghai',
  });
  await createDailyEntry(owner, {
    rawInput: '协作机制真正的障碍是流程没变，但是大家还在按老办法做。',
    requestKey: `p157http-e2-${crypto.randomUUID()}`, localDate: '2026-12-10', timezone: 'Asia/Shanghai',
  });
  await addKnowledgeSource({
    ownerId: owner, name: '协作机制资料', kind: 'text',
    content: '协作机制的资料强调流程与反馈，协作机制不是加人就能解决。',
  });

  /* ---------- 异步回顾 ---------- */
  const review = await req('POST', '/api/p15/review', {
    body: { from: '2026-12-01', to: '2026-12-14', granularity: 'custom', mode: 'rule' },
  });
  assert(review.status === 202 || review.status === 200, '回顾任务应创建成功');
  const reviewJob = await waitJob(review.json.jobId);
  assert(reviewJob.resultRef, '回顾任务应回写 review id');
  const latest = await req('GET', '/api/p15/review?from=2026-12-01&to=2026-12-14');
  const insights = latest.json.review?.insights ?? [];
  assert(insights.length > 0, '应读到真实洞察');
  assert(insights.every((i) => i.layer && i.evidenceKind && i.evidenceRefs.length > 0), '洞察应带分层与来源');
  ok(`真实 HTTP：异步回顾产 ${insights.length} 条洞察，均带 layer/evidenceKind/来源`);

  /* ---------- 主动发现 ---------- */
  const discover = await req('POST', '/api/p157/discover', {
    body: { mode: 'rule', keyword: '协作机制' },
  });
  assert(discover.status === 202 || discover.status === 200, '发现任务应创建成功');
  const discoverJob = await waitJob(discover.json.jobId);
  assert(discoverJob.resultRef, '发现任务应回写 run id');
  const listed = await req('GET', '/api/p157/candidates');
  assert(listed.status === 200 && listed.json.candidates.length > 0, '候选列表应非空');
  const candidate = listed.json.candidates[0];
  assert(/rule/.test(candidate.promptVersion ?? '') && candidate.sourceRefs?.length > 0, '候选应标规则来源并带真实证据');
  ok(`真实 HTTP：主动发现产 ${listed.json.candidates.length} 条候选，规则来源与证据可见`);

  /* ---------- 详情、修改、隔离 ---------- */
  const detail = await req('GET', `/api/p157/candidates/${candidate.id}`);
  assert(detail.status === 200 && detail.json.sources.length > 0 && detail.json.events.length > 0, '详情应含来源与事件');
  const modified = await req('POST', `/api/p157/candidates/${candidate.id}/action`, {
    body: { action: 'modify', title: '作者确认的标题' },
  });
  assert(modified.status === 200 && modified.json.candidate.title === '作者确认的标题', '作者修改应落库');
  const foreign = await req('GET', `/api/p157/candidates/${candidate.id}`, { signedCookie: otherCookie });
  assert(foreign.status === 404, '跨 owner 详情应 404');
  ok('真实 HTTP：候选详情/修改可用，跨 owner 隔离返回 404');

  /* ---------- 作者确认才转正式选题 ---------- */
  const toTopic = await req('POST', `/api/p157/candidates/${candidate.id}/action`, {
    body: { action: 'to_topic' },
  });
  assert(toTopic.status === 200 && toTopic.json.topicId, '作者确认应创建正式选题');
  const topics = await req('GET', '/api/topics');
  assert(topics.status === 200, '正式选题列表应可访问');
  ok('真实 HTTP：候选经作者确认才进入 P12 正式选题');

} finally {
  const pg = (await import('pg')).default;
  const c = new pg.Client({ connectionString: dbUrl });
  await c.connect();
  for (const table of [
    'p157_candidate_events', 'p157_candidate_sources', 'p15_topic_candidates',
    'insight_feedback_events', 'thought_insights', 'thought_reviews',
    'p15_jobs', 'topic_discovery_runs', 'topic_recommendations', 'topics',
    'habit_activities', 'p157_source_events', 'knowledge_sources', 'daily_entries',
  ]) {
    await c.query(`delete from ${table} where owner_id=$1`, [owner]).catch(() => {});
  }
  await c.query('delete from users where id=$1', [owner]).catch(() => {});
  await c.end();
}

console.log(`\n[P15.7 HTTP] ${passed} PASS / ${failed} FAIL`);
process.exit(failed ? 1 : 0);
