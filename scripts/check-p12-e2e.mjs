/**
 * P12.6 端到端场景 A–F：真实 HTTP 会话走完整业务链，不 mock 接口。
 * 所有写入数据都在结束前清理；只验证本账号可见内容。
 */
import { readFileSync } from 'node:fs';

const envText = readFileSync('.env.local', 'utf8');
const env = Object.fromEntries(envText.split(/\r?\n/).filter((l) => l && !l.startsWith('#')).map((l) => {
  const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
}));
const base = process.env.TEST_BASE_URL ?? 'http://localhost:3000';
const pg = (await import('pg')).default;
const client = new pg.Client({ connectionString: env.DATABASE_URL });
await client.connect();

let passed = 0; let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) { if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); } }

// 复用已有真实项目与其 owner 会话签名，绝不创建假用户。
const { rows: [project] } = await client.query('SELECT id, owner_id, title FROM projects ORDER BY created_at LIMIT 1');
assert(!!project, '需要一个真实项目做端到端验证');

const encoder = new TextEncoder();
const key = await crypto.subtle.importKey('raw', encoder.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
const sigBytes = await crypto.subtle.sign('HMAC', key, encoder.encode(project.owner_id));
const cookie = `wg_author=${project.owner_id}.${Buffer.from(sigBytes).toString('base64url')}`;

async function req(path, options = {}) {
  const res = await fetch(`${base}${path}`, {
    ...options,
    headers: { cookie, 'content-type': 'application/json', ...(options.headers ?? {}) },
  });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body, text };
}
const post = (path, data) => req(path, { method: 'POST', body: JSON.stringify(data) });
const del = (path, data) => req(path, { method: 'DELETE', body: JSON.stringify(data) });

const createdIds = { topic: null, tasks: [], runs: [], recommendations: [] };

try {
  // 场景 A：随手记录 → 离开 → 重进仍在，原文不变
  const raw = `P12 E2E 场景A：AI 工具为什么买了却不提高效率？（${Date.now()}）`;
  const a1 = await post('/api/topics', { rawInput: raw });
  assert(a1.status === 201 && a1.body.topic?.id, `A 快速记录成功 (${a1.status})`);
  createdIds.topic = a1.body.topic.id;
  const a2 = await req(`/api/topics/${createdIds.topic}`);
  assert(a2.status === 200 && a2.body.topic.rawInput === raw, 'A 重进后原文原样保留');
  const a3 = await post('/api/topics', { rawInput: raw });
  assert(a3.body.topic.id === createdIds.topic, 'A 重复请求幂等，不产生第二条');
  const aPage = await req(`/topics/${createdIds.topic}`);
  assert(aPage.status === 200 && aPage.text.includes(raw), 'A 详情页面真实渲染原文');
  ok('场景 A：一句话记录 / 重进可见 / 原文不变 / 幂等');

  // 场景 C：问题意识打磨 —— 规则阶段生效、不给总分、原文不覆盖
  const c = await post(`/api/topics/${createdIds.topic}/coach`, {});
  assert(c.status === 200 && c.body.proposal, `C 打磨成功 (${c.status})`);
  assert(!('score' in c.body.proposal) && !('totalScore' in c.body.proposal), 'C 提案不给总分');
  assert(c.body.appliedRules.length > 0, 'C 当次规则版本快照存在');
  const cAfter = await req(`/api/topics/${createdIds.topic}`);
  assert(cAfter.body.topic.rawInput === raw, 'C 打磨不覆盖原文');
  ok('场景 C：规则生效 / 追问缺口 / 无总分 / 原文不覆盖');

  // 场景 B：AI 选题发现（确定性版）—— 真实来源、不足明说、保存才入库
  const b = await post('/api/topics/discover', { focus: 'AI 工具', audience: '企业老板' });
  assert(b.status === 200 && typeof b.body.insufficient === 'boolean', `B 发现成功 (${b.status})`);
  const b2 = await post('/api/topics/discover', { focus: 'AI 工具', audience: '企业老板' });
  assert(b2.body.reused === true && b2.body.runId === b.body.runId, 'B 相同请求幂等复用');
  if (b.body.runId) createdIds.runs.push(b.body.runId);
  for (const rec of b.body.recommendations ?? []) createdIds.recommendations.push(rec.id);
  if (b.body.insufficient) {
    assert(b.body.reason.includes('不会凭空生成'), 'B 资料不足时明说不伪造');
  } else {
    const withSources = (b.body.recommendations ?? []).every((r) => r.sourcesJson?.length > 0);
    assert(withSources, 'B 每条推荐都有真实来源');
    const separated = (b.body.recommendations ?? []).every((r) =>
      (r.claimsJson ?? []).every((c) => ['confirmed', 'inferred', 'hypothesis'].includes(c.kind)));
    assert(separated, 'B 区分作者确认/系统推断/待验证假设');
  }
  ok(`场景 B：发现 ${b.body.recommendations?.length ?? 0} 条 / 来源可追溯 / 幂等`);

  // 场景 D：一题多作 —— 同一选题两个不同形态任务，各自独立
  for (const [form, purpose] of [['long_form', 'explain'], ['spoken_script', 'convert']]) {
    const d = await post(`/api/topics/${createdIds.topic}/tasks`, {
      projectId: project.id,
      title: `E2E-${form}`,
      contentForm: form,
      primaryPurpose: purpose,
      channelFamily: form === 'long_form' ? 'article_platform' : 'short_video',
      ...(purpose === 'convert' ? { valuePromise: '看完就知道瓶颈在哪', callToAction: '预约一次流程诊断' } : {}),
    });
    assert(d.status === 201 && d.body.output?.id, `D ${form} 任务创建 (${d.status})`);
    createdIds.tasks.push(d.body.output.id);
  }
  assert(createdIds.tasks.length === 2 && createdIds.tasks[0] !== createdIds.tasks[1], 'D 一个选题派生两个不同任务');
  const dList = await req(`/api/topics/${createdIds.topic}/tasks`);
  assert(dList.body.tasks.length >= 2, 'D 关联列表读到两个任务');
  ok('场景 D：一题多作 / 不同 Profile / 关联可查');

  // 场景 E：直接创作仍然可用 —— 不经过选题库创建 P11 输出
  const e = await post('/api/writing-outputs', {
    projectId: project.id,
    title: `E2E-直接创作-${Date.now()}`,
    profile: {
      contentForm: 'long_form', primaryPurpose: 'share', channelFamily: 'general',
      audience: { description: '普通读者' }, constraints: {},
    },
  });
  assert(e.status === 201 && e.body.output?.id, `E 直接创作成功 (${e.status})`);
  createdIds.tasks.push(e.body.output.id);
  ok('场景 E：不经过选题库也能直接创建 P11 任务');

  // 场景 F：新手引导与帮助中心可访问，示例明确标注
  const f1 = await req('/help');
  assert(f1.status === 200 && f1.text.includes('帮助与指南'), 'F 帮助中心可访问');
  const f2 = await req('/help/demo');
  assert(f2.status === 200 && f2.text.includes('演示内容') && f2.text.includes('不写入'), 'F 示例项目明确标注');
  const f3 = await req('/');
  // 首页信息架构改版后：老用户看到工作台，「快速记录 / 记一个选题 / 新建一本」三个入口仍在。
  assert(f3.status === 200 && f3.text.includes('快速记录') && f3.text.includes('记一个选题') && f3.text.includes('新建一本'), 'F 首页记录/发现库/直接创作入口真实渲染');
  const guideSource = readFileSync('components/features/FirstVisitGuide.tsx', 'utf8');
  assert(guideSource.includes('帮我发现选题') && guideSource.includes('我有一个想法') && guideSource.includes('跳过'), 'F 首次引导三选一可跳过');
  ok('场景 F：帮助中心 / 示例隔离 / 首页三入口');

  // 场景 A 清理：删除选题不误删任务
  const cleanup = await del(`/api/topics/${createdIds.topic}`, { confirm: 'DELETE' });
  assert(cleanup.status === 200, '清理选题成功');
  const { rows: tasksAfter } = await client.query('SELECT id FROM writing_outputs WHERE id = ANY($1::uuid[])', [createdIds.tasks]);
  assert(tasksAfter.length === createdIds.tasks.length, '删除选题后所有写作任务仍在');
  ok('删除安全：删选题不误删任何作品');
} finally {
  // 兜底清理：移除本次创建的任务、关系与选题
  if (createdIds.topic) {
    await client.query('DELETE FROM topic_task_links WHERE topic_id=$1', [createdIds.topic]);
    await client.query('DELETE FROM topic_analysis_runs WHERE topic_id=$1', [createdIds.topic]);
    await client.query('DELETE FROM topics WHERE id=$1', [createdIds.topic]);
  }
  for (const id of createdIds.runs) {
    const { rows } = await client.query('SELECT id FROM topic_recommendations WHERE run_id=$1', [id]);
    for (const r of rows) await client.query('DELETE FROM topic_recommendations WHERE id=$1', [r.id]);
    await client.query('DELETE FROM topic_discovery_runs WHERE id=$1', [id]);
  }
  for (const id of createdIds.tasks) {
    await client.query('DELETE FROM topic_task_links WHERE output_id=$1', [id]);
    await client.query('DELETE FROM writing_outputs WHERE id=$1', [id]);
  }
  await client.end();
}

console.log(`\nP12.6 端到端场景：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
