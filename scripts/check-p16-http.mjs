/**
 * P16 真实 HTTP 抽验：对 next start 生产构建发真实请求，验证 Worker 状态、
 * 从 P15.7 候选转出的 Topic 采访、素材候选、写作准备与跨 owner 隔离。
 *
 * 不注入 fetch，不调用真实模型（发现走 rule 模式）。
 * 用法：先在 3100 端口起 `PORT=3100 npm run start`，并另起 `npm run worker:p15`，
 * 再运行 `npm run check:p16-http`。Worker 未运行时异步发现任务不会完成。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
const secret = envText.match(/^SESSION_SECRET=(.*)$/m)?.[1]?.trim();
if (!dbUrl || !secret) {
  console.error('FAIL: 缺 DATABASE_URL / SESSION_SECRET');
  process.exit(1);
}
process.env.DATABASE_URL = dbUrl;
process.env.SESSION_SECRET = secret;
register('./ts-test-loader.mjs', import.meta.url);

const { signOwnerId, SESSION_COOKIE } = await import('../lib/auth/token.ts');
const { createDailyEntry } = await import('../lib/repo/daily-entries.ts');
const { addKnowledgeSource } = await import('../lib/repo/conversation.ts');
const { createProject } = await import('../lib/repo/writing.ts');

const BASE = process.env.P16_BASE_URL ?? 'http://127.0.0.1:3100';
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
    method,
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  return { status: res.status, json, text };
}

async function waitJob(jobId) {
  for (let i = 0; i < 150; i += 1) {
    const row = await req('GET', `/api/p15/jobs/${jobId}`);
    assert(row.status === 200 && row.json.job, '任务应可查询');
    const job = row.json.job;
    if (job.status === 'done') return job;
    if (job.status === 'failed' || job.status === 'cancelled') {
      throw new Error(`任务未成功：${job.status} ${job.lastError ?? ''}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('任务等待超时；请确认 npm run worker:p15 正在运行');
}

try {
  /* ---------- 1. Worker 真实状态 API ---------- */
  const status = await req('GET', '/api/p157/worker/status');
  assert(status.status === 200 && typeof status.json.healthy === 'boolean', 'Worker 状态应返回真实健康字段');
  assert(typeof status.json.holderId === 'string' && typeof status.json.leaseUntil === 'string' && typeof status.json.message === 'string', 'Worker 状态应含租约与如实提示');
  ok(`真实 HTTP：Worker 状态可读（healthy=${status.json.healthy}，未运行时如实提示）`);

  /* ---------- 2. 造真实素材，经候选确认得到 Topic ---------- */
  const project = await createProject(owner, { title: 'P16 HTTP 验收稿' });
  await createDailyEntry(owner, {
    rawInput: '客户续费不是因为功能多，而是交付责任清楚；我见过返工后客户立刻续费。',
    requestKey: `p16http-e1-${crypto.randomUUID()}`,
    localDate: '2026-12-02',
    timezone: 'Asia/Shanghai',
  });
  await addKnowledgeSource({
    ownerId: owner,
    name: '交付责任资料',
    kind: 'text',
    content: '交付责任清楚时客户续费更稳定，功能数量不是主因。',
  });

  const discover = await req('POST', '/api/p157/discover', { body: { mode: 'rule', keyword: '交付责任' } });
  assert(discover.status === 202 || discover.status === 200, '发现任务应创建成功');
  await waitJob(discover.json.jobId);
  const listed = await req('GET', '/api/p157/candidates');
  assert(listed.status === 200 && listed.json.candidates.length > 0, '应读到真实候选');
  const candidate = listed.json.candidates[0];

  const toTopic = await req('POST', `/api/p157/candidates/${candidate.id}/action`, { body: { action: 'to_topic' } });
  assert(toTopic.status === 200 && toTopic.json.topicId, '作者确认后应产生正式 Topic');
  const topicId = toTopic.json.topicId;
  ok(`真实 HTTP：P15.7 候选经作者确认转成 Topic（${topicId}）`);

  /* ---------- 3. 从 Topic 打开采访，scope 必须真实落库 ---------- */
  const before = await req('GET', `/api/topics/${topicId}/interview?projectId=${project.id}`);
  assert(before.status === 200 && before.json.active === null, '新 Topic 不应伪造活动采访');

  const started = await req('POST', `/api/topics/${topicId}/interview`, {
    body: { projectId: project.id, action: 'start', requestKey: `p16http-start-${crypto.randomUUID()}` },
  });
  assert(started.status === 200 && started.json.sessionId, `Topic 采访应启动成功：${started.json.error ?? ''}`);
  assert(['model', 'fallback', 'unconfigured'].includes(started.json.modelStatus), '采访必须如实标注模型状态');
  const after = await req('GET', `/api/topics/${topicId}/interview?projectId=${project.id}`);
  assert(after.status === 200 && after.json.active?.scopeType === 'topic', '活动采访必须保存 topic scope');
  assert(after.json.active?.scopeId === topicId, '活动采访必须围绕该 Topic');
  // 无素材缺口时规则层明确承认找不到具体缺口，不伪造问题；两种结果都属真实行为。
  const honestNoGap = typeof started.json.text === 'string' && started.json.text.includes('找不到足够具体的缺口');
  assert(after.json.counts.asked >= 1 || honestNoGap, '采访应产生真实问题，或如实说明当前没有足够缺口');
  ok(`真实 HTTP：Topic 采访启动、scope 落库，模型状态 ${started.json.modelStatus}${honestNoGap ? '，无缺口时如实降级' : `，已问 ${after.json.counts.asked} 题`}`);

  /* ---------- 4. 写作准备四层可读，且不自动创建任务 ---------- */
  const prep = await req('GET', `/api/topics/${topicId}/writing-prep?projectId=${project.id}`);
  assert(prep.status === 200, '写作准备应可读');
  for (const field of ['confirmedMaterials', 'rawAnswers', 'pendingMaterials', 'summary', 'gaps']) {
    assert(field in prep.json, `写作准备应含 ${field} 分层字段`);
  }
  assert(Array.isArray(prep.json.tasks) && prep.json.tasks.length === 0, '采访不得自动创建写作任务');
  ok('真实 HTTP：写作准备四层可读，未显式确认前没有写作任务');

  /* ---------- 5. 素材候选按 Topic 过滤 ---------- */
  const materials = await req('GET', `/api/topics/${topicId}/materials?projectId=${project.id}&status=all`);
  assert(materials.status === 200 && Array.isArray(materials.json.candidates), '素材候选应可按 Topic 列出');
  const foreignCandidate = await req('POST', `/api/topics/${topicId}/materials`, {
    body: {
      projectId: project.id,
      candidateId: crypto.randomUUID(),
      decision: 'confirmed',
    },
  });
  assert(foreignCandidate.status === 404, '不属于当前 Topic 的候选不得被确认');
  ok('真实 HTTP：素材候选按 Topic 过滤，跨 Topic 候选确认被拒');

  /* ---------- 6. 跨 owner 与跨 project 隔离 ---------- */
  const foreignInterview = await req('GET', `/api/topics/${topicId}/interview?projectId=${project.id}`, { signedCookie: otherCookie });
  const foreignPrep = await req('GET', `/api/topics/${topicId}/writing-prep?projectId=${project.id}`, { signedCookie: otherCookie });
  const foreignMaterials = await req('GET', `/api/topics/${topicId}/materials?projectId=${project.id}`, { signedCookie: otherCookie });
  assert(foreignInterview.status === 404 && foreignPrep.status === 404 && foreignMaterials.status === 404, '跨 owner 的三个 P16 接口都应 404');
  const wrongProject = await req('GET', `/api/topics/${topicId}/writing-prep?projectId=${crypto.randomUUID()}`);
  assert(wrongProject.status === 404, '跨 project 读取选题写作准备应 404');
  ok('真实 HTTP：Topic 采访/写作准备/素材候选跨 owner 与跨 project 全部拒绝');

  console.log(`\n[P16-HTTP] ${passed} PASS / ${failed} FAIL`);
} catch (error) {
  console.error('[P16-HTTP] 中断：', error instanceof Error ? error.message : String(error));
} finally {
  if (failed > 0) process.exitCode = 1;
}
