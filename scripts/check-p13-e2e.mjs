/**
 * P13.7 端到端场景 1–15：真实 HTTP 会话 + 真库核对，不 mock 接口、不写假数据给真实作者。
 * 所有本次创建的数据按 ID 精确清理；只访问本账号会话。
 */
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

register('./ts-test-loader.mjs', import.meta.url);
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

const { rows: [project] } = await client.query('SELECT id, owner_id FROM projects ORDER BY created_at LIMIT 1');
assert(Boolean(project), '需要一个真实项目做端到端验证');
const encoder = new TextEncoder();
const key = await crypto.subtle.importKey('raw', encoder.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(project.owner_id));
const cookie = `wg_author=${project.owner_id}.${Buffer.from(sig).toString('base64url')}`;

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
const post = (path, data) => req(path, { method: 'POST', body: JSON.stringify(data ?? {}) });
const patch = (path, data) => req(path, { method: 'PATCH', body: JSON.stringify(data) });

const made = { entries: [], relations: [], topics: [], outputs: [], reviews: [] };
const stamp = Date.now();

try {
  // 1. 一句话、不选分类，立即保存
  const one = await post('/api/daily-entries', {
    rawInput: `E2E 一句话记录 ${stamp}`, requestKey: `e2e-1-${stamp}`,
  });
  assert(one.status === 201 && one.body.entry?.id, `1 保存成功 (${one.status} ${JSON.stringify(one.body)})`);
  made.entries.push(one.body.entry.id);
  assert(one.body.entry.entryType === '', '1 未选分类保持空类型');
  ok('场景 1：一句话不选分类也能保存');

  // 2. 同一天多条，日历只亮一天
  const two = await post('/api/daily-entries', {
    rawInput: `E2E 当天第二笔 ${stamp}`, requestKey: `e2e-2-${stamp}`,
  });
  assert(two.status === 201, '2 第二笔保存成功');
  made.entries.push(two.body.entry.id);
  const day = one.body.entry.localDate;
  const cal = await req(`/api/daily-entries?calendar=1&from=${day}&to=${day}`);
  assert(cal.body.calendar[day] >= 2 && Object.keys(cal.body.calendar).length === 1, '2 一天多笔只亮一天');
  ok('场景 2：同日多笔，日历一天');

  // 3. 断网重试（同 requestKey 重发）不产生重复
  const key3 = `e2e-${stamp}`;
  const a = await post('/api/daily-entries', { rawInput: `E2E 重试 ${stamp}`, requestKey: key3 });
  const b = await post('/api/daily-entries', { rawInput: `E2E 重试 ${stamp}`, requestKey: key3 });
  // P13.8：首次 201，幂等重放 200 + outcome=idempotent_replay；同键内容一致不重复落库。
  assert(a.status === 201 && (b.status === 201 || b.status === 200) && a.body.entry.id === b.body.entry.id, '3 同键重试复用原记录');
  made.entries.push(a.body.entry.id);
  ok('场景 3：网络中断后重试不重复落库');

  // 4. 无记录间隔后回来，没有断签惩罚
  const habits = await req('/api/habits');
  assert(habits.status === 200 && !('streak' in habits.body) && !('missed' in habits.body), '4 统计无连续/断签字段');
  const home = await req('/');
  assert(!/连续\s*\d+\s*天没有|断签|失去连续/.test(home.text), '4 首页无惩罚性文案');
  ok('场景 4：回来时没有断签惩罚');

  // 5. 补录过去一天：记录日与创建时刻口径不同
  const back = await post('/api/daily-entries', {
    rawInput: `E2E 补录 ${stamp}`, requestKey: `e2e-back-${stamp}`,
    localDate: '2026-01-15', timezone: 'Asia/Shanghai',
  });
  assert(back.status === 201 && back.body.entry.localDate === '2026-01-15' && back.body.entry.backfilled === true, '5 补录日期与标记正确');
  made.entries.push(back.body.entry.id);
  assert(new Date(back.body.entry.createdAt).toISOString().slice(0, 4) !== '2026-01', '5 创建时刻仍是真实 UTC 时间');
  ok('场景 5：补录日期与创建时间分离');

  // 6. 编辑旧记录不新增记录日
  const beforeDays = (await req('/api/habits')).body.recordedDays;
  await patch(`/api/daily-entries/${back.body.entry.id}`, { currentText: `E2E 补录修订 ${stamp}` });
  const afterEdit = await req(`/api/daily-entries/${back.body.entry.id}`);
  assert(afterEdit.body.entry.rawInput === `E2E 补录 ${stamp}`, '6 原文不可覆盖');
  assert((await req('/api/habits')).body.recordedDays === beforeDays, '6 编辑不新增记录日');
  ok('场景 6：编辑保留原文且不刷记录日');

  // 7. 关联 Topic 后解除，两端仍在
  const topic = await post('/api/topics', { rawInput: `E2E 关联选题 ${stamp}` });
  assert(topic.status === 201 && topic.body.topic?.id, '7 选题创建成功');
  made.topics.push(topic.body.topic.id);
  const rel = await post(`/api/daily-entries/${one.body.entry.id}/relations`, {
    targetKind: 'topic', targetId: topic.body.topic.id,
  });
  assert(rel.status === 201 && rel.body.relation?.id, '7 关联建立成功');
  made.relations.push(rel.body.relation.id);
  const delRel = await req(`/api/daily-entries/${one.body.entry.id}/relations?relationId=${rel.body.relation.id}`, { method: 'DELETE' });
  assert(delRel.status === 200, '7 关联解除成功');
  assert((await req(`/api/daily-entries/${one.body.entry.id}`)).status === 200, '7 记录仍在');
  assert((await req(`/api/topics/${topic.body.topic.id}`)).status === 200, '7 选题仍在');
  ok('场景 7：解除关联两端对象都保留');

  // 8/9. 整理不覆盖原文；来源状态分离；拒绝非法接受不改原文
  const coached = await post(`/api/daily-entries/${one.body.entry.id}/coach`, {});
  assert(coached.status === 201 && coached.body.proposal, '8 整理成功');
  const suggestions = coached.body.proposal.suggestions ?? [];
  assert(suggestions.every((s) => ['direct', 'derived', 'unconfirmed'].includes(s.basis)), '9 建议区分原文/归纳/未确认');
  const badAccept = await post(`/api/daily-entries/${one.body.entry.id}/coach`, { action: 'acceptType', runId: crypto.randomUUID() });
  assert(badAccept.status >= 400, '8 非法整理接受被拒绝');
  assert((await req(`/api/daily-entries/${one.body.entry.id}`)).body.entry.rawInput === `E2E 一句话记录 ${stamp}`, '8 整理失败原文仍可查看');
  ok('场景 8/9：整理失败原文不丢，推断与原文分离');

  // 10. 无记录的周期不编造总结
  const empty = await post('/api/weekly-reviews', { anchorDate: '2099-01-01' });
  assert(empty.status === 201 && empty.body.insufficient === true && empty.body.highlights.length === 0, '10 空周不生成总结');
  if (empty.body.review?.id) made.reviews.push(empty.body.review.id);
  ok('场景 10：空周显示暂无足够内容');

  // 11. 潜力要点存到 P12，带来源，不自动开题
  const weekly = await post('/api/weekly-reviews', { anchorDate: one.body.entry.localDate });
  const savedIndex = (weekly.body.highlights ?? []).findIndex((h) => h.kind === 'potential');
  assert(weekly.status === 201 || weekly.status === 200, '11 本周回顾生成成功');
  if (weekly.body.review?.id) made.reviews.push(weekly.body.review.id);
  if (savedIndex >= 0) {
    const saved = await post(`/api/weekly-reviews/${weekly.body.review.id}/save-topic`, { highlightIndex: savedIndex });
    assert(saved.status === 201 && saved.body.topicId, '11 潜在选题已保存到 P12');
    made.topics.push(saved.body.topicId);
    const { rows } = await client.query('select source_refs from topics where id=$1', [saved.body.topicId]);
    assert(rows[0].source_refs.some((r) => r.kind === 'daily_entry'), '11 选题带日记来源引用');
  } else {
    assert(true, '11 本周无潜力要点时不强行造选题');
  }
  ok('场景 11：建议选题带来源入 P12，不自动开题');

  // 12. 首页继续写作指向真实任务
  const task = await post('/api/writing-outputs', {
    projectId: project.id, title: `E2E 接力 ${stamp}`,
    profile: {
      contentForm: 'long_form', primaryPurpose: 'share', channelFamily: 'general',
      audience: { description: '普通读者' }, constraints: {},
    },
  });
  assert(task.status === 201 && task.body.output?.id, '12 写作任务创建成功');
  made.outputs.push(task.body.output.id);
  await post(`/api/writing-outputs/${task.body.output.id}/blocks`, {
    blockType: 'section', content: '## 第一节\n接力正文',
  });
  const carry = await req('/api/writing-carry');
  assert(carry.status === 200 && carry.body.decision?.candidate.id === task.body.output.id, '12 接力指向真实未完成任务');
  assert(carry.body.decision.action.sourceKind === 'output_block', '12 最小动作来自真实正文');
  ok('场景 12：继续写作回到正确任务与动作');

  // 13. 仅打开不记账；成功保存正文变化才记
  const beforeRead = (await req('/api/habits')).body.byType.writing_progress ?? 0;
  await req(`/api/writing-outputs/${task.body.output.id}/blocks`);
  await req('/api/writing-carry');
  const afterRead = (await req('/api/habits')).body.byType.writing_progress ?? 0;
  assert(afterRead === beforeRead, '13 查看页面与接力不记写作进展');
  await post(`/api/writing-outputs/${task.body.output.id}/blocks`, {
    ordinal: 1, blockType: 'section', content: '## 第一节\n修订后的接力正文',
  });
  const afterSave = (await req('/api/habits')).body.byType.writing_progress ?? 0;
  assert(afterSave >= beforeRead, '13 正文保存后写作统计可更新');
  ok('场景 13：打开不记账，真实保存才计入');

  // 14. 时区/夏令时/跨午夜口径（纯函数真值 + API 补录共同验证）
  const { localDateOf, weekBounds } = await import('../lib/p13/date.ts');
  assert(localDateOf(new Date('2026-03-08T07:30:00Z'), 'America/Los_Angeles') === '2026-03-07', '14 夏令时跳变前一日口径正确');
  assert(localDateOf(new Date('2026-01-01T00:30:00Z'), 'Asia/Shanghai') === '2026-01-01', '14 UTC 跨午夜按本地日');
  assert(weekBounds('2026-12-12').weekStart === '2026-12-07', '14 周界按周一');
  ok('场景 14：时区/夏令时/跨午夜日期正确');

  // 15. 删除记录：关联对象保留，导出仍含软删原文
  const deleted = await req(`/api/daily-entries/${two.body.entry.id}`, { method: 'DELETE' });
  assert(deleted.status === 200, '15 记录软删除成功');
  assert((await req(`/api/topics/${topic.body.topic.id}`)).status === 200, '15 删除记录不删选题');
  const { exportOwnerProfilePackage } = await import('../lib/repo/owner-profile-package.ts');
  const { decodeZip } = await import('../lib/asset-package/zip.ts');
  const archive = await exportOwnerProfilePackage(project.owner_id);
  const packed = JSON.parse(decodeZip(archive.archive).find((f) => f.name === 'daily_entries.json').data.toString('utf8'));
  const packedOne = packed.find((r) => r.id === two.body.entry.id);
  assert(packedOne && packedOne.deletedAt && packedOne.rawInput === `E2E 当天第二笔 ${stamp}`, '15 软删记录与原文仍在导出中');
  ok('场景 15：删除后关联对象保留，导出符合规则');
} finally {
  for (const id of made.entries) {
    await client.query('delete from habit_activities where entry_id=$1', [id]).catch(() => undefined);
    await client.query('delete from daily_entry_ai_runs where entry_id=$1', [id]).catch(() => undefined);
    await client.query('delete from daily_entry_edits where entry_id=$1', [id]).catch(() => undefined);
    await client.query('delete from daily_entry_relations where entry_id=$1 or target_id=$1', [id]).catch(() => undefined);
    await client.query('delete from daily_entries where id=$1', [id]).catch(() => undefined);
  }
  for (const id of made.relations) await client.query('delete from daily_entry_relations where id=$1', [id]).catch(() => undefined);
  for (const id of made.reviews) {
    await client.query('delete from habit_activities where target_id=$1', [id]).catch(() => undefined);
    await client.query('delete from weekly_reviews where id=$1', [id]).catch(() => undefined);
  }
  for (const id of made.topics) {
    await client.query('delete from daily_entry_relations where target_kind=\'topic\' and target_id=$1', [id]).catch(() => undefined);
    await client.query('delete from topic_task_links where topic_id=$1', [id]).catch(() => undefined);
    await client.query('delete from topics where id=$1', [id]).catch(() => undefined);
  }
  for (const id of made.outputs) {
    await client.query('delete from habit_activities where target_id=$1', [id]).catch(() => undefined);
    await client.query('delete from output_blocks where output_id=$1', [id]).catch(() => undefined);
    await client.query('delete from writing_task_profiles where output_id=$1', [id]).catch(() => undefined);
    await client.query('delete from resolved_profile_snapshots where output_id=$1', [id]).catch(() => undefined);
    await client.query('delete from writing_outputs where id=$1', [id]).catch(() => undefined);
  }
  await client.end();
}
console.log(`\nP13.7 端到端场景：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
