/**
 * P13.8.2 保存幂等与内容保护回归：覆盖需求 §3.4 的 A–E 五个故障场景
 * + 乐观并发（场景 E）+ 内容 Hash 语义 + 事务性。真库、自清理。
 */
import { register } from 'node:module';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

register('./ts-test-loader.mjs', import.meta.url);
const entries = await import('../lib/repo/daily-entries.ts');
const idem = await import('../lib/p13/idempotency.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

// ---------- 纯函数：内容 Hash 语义 ----------
const base = { rawInput: '一个想法', entryType: '', localDate: '2026-12-13' };
const h1 = idem.payloadHashOf(base);
assert(h1 === idem.payloadHashOf({ ...base, rawInput: '  一个想法  ' }), '首尾空白不影响 Hash');
assert(h1 !== idem.payloadHashOf({ ...base, rawInput: '另一个想法' }), '正文不同 → Hash 不同');
assert(h1 !== idem.payloadHashOf({ ...base, entryType: 'idea' }), '类型不同 → Hash 不同');
assert(h1 !== idem.payloadHashOf({ ...base, localDate: '2026-12-12' }), '日期不同 → Hash 不同');
assert(h1 === idem.payloadHashOf({ ...base, requestKey: 'k1' }), 'requestKey 不参与 Hash');
assert(h1 === idem.payloadHashOf({ ...base, timezone: 'Europe/London' }), '时区不参与 Hash');
ok('内容 Hash 只随正文/类型/日期变化');

// 来源指纹：顺序无关、内容相关
const fp1 = idem.sourceFingerprintOf([{ id: 'a', textHash: 'h1' }, { id: 'b', textHash: 'h2' }]);
const fp2 = idem.sourceFingerprintOf([{ id: 'b', textHash: 'h2' }, { id: 'a', textHash: 'h1' }]);
assert(fp1 === fp2, '来源顺序不同 → 指纹相同');
assert(fp1 !== idem.sourceFingerprintOf([{ id: 'a', textHash: 'h1' }]), '来源减少 → 指纹变化');
assert(fp1 !== idem.sourceFingerprintOf([{ id: 'a', textHash: 'h1' }, { id: 'b', textHash: 'hX' }]), '来源正文变化 → 指纹变化');
ok('来源指纹对顺序不敏感、对内容敏感');

// ---------- 真库：A–E 场景 ----------
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const owner = randomUUID();
try {
  await client.query('INSERT INTO users (id) VALUES ($1) ON CONFLICT DO NOTHING', [owner]);

  // 场景 A：服务端已提交但响应丢失，客户端重试相同请求
  const keyA = `A-${randomUUID()}`;
  const firstA = await entries.createDailyEntry(owner, { rawInput: '场景A内容', requestKey: keyA });
  const retryA = await entries.createDailyEntry(owner, { rawInput: '场景A内容', requestKey: keyA });
  assert(firstA.outcome === 'created', 'A 首次为 created');
  assert(retryA.outcome === 'idempotent_replay', 'A 重试为幂等命中');
  assert(retryA.entry.id === firstA.entry.id, 'A 重试返回同一条记录');
  const countA = (await client.query('SELECT count(*)::int n FROM daily_entries WHERE owner_id=$1 AND request_key=$2', [owner, keyA])).rows[0].n;
  assert(countA === 1, 'A 数据库只有一笔记录');
  ok('场景 A：响应丢失后重试，只存在一笔且能确认原保存成功');

  // 场景 B：提交旧内容后响应丢失，用户改正文再存（换新键）
  const keyB1 = `B1-${randomUUID()}`;
  await entries.createDailyEntry(owner, { rawInput: '旧内容', requestKey: keyB1 });
  const keyB2 = `B2-${randomUUID()}`;
  const newB = await entries.createDailyEntry(owner, { rawInput: '修改后的新内容', requestKey: keyB2 });
  assert(newB.outcome === 'created', 'B 新内容用新键新建');
  const rowsB = await client.query("SELECT current_text FROM daily_entries WHERE owner_id=$1 AND request_key=$2", [owner, keyB2]);
  assert(rowsB.rows[0].current_text === '修改后的新内容', 'B 最终落库为用户修改后的新内容');
  ok('场景 B：改内容后换新键，新内容正确落库');

  // 场景 C：两个相同请求同时提交
  const keyC = `C-${randomUUID()}`;
  const resultsC = await Promise.allSettled([
    entries.createDailyEntry(owner, { rawInput: '并发相同内容', requestKey: keyC }),
    entries.createDailyEntry(owner, { rawInput: '并发相同内容', requestKey: keyC }),
    entries.createDailyEntry(owner, { rawInput: '并发相同内容', requestKey: keyC }),
  ]);
  const fulfilled = resultsC.filter((r) => r.status === 'fulfilled');
  const countC = (await client.query('SELECT count(*)::int n FROM daily_entries WHERE owner_id=$1 AND request_key=$2', [owner, keyC])).rows[0].n;
  assert(countC === 1, 'C 并发相同请求只创建一笔');
  assert(fulfilled.length >= 1, 'C 至少一个请求成功');
  const createdC = fulfilled.filter((r) => r.value.outcome === 'created');
  assert(createdC.length <= 1, 'C 最多一次 created，其余要么幂等要么被唯一约束挡下');
  ok('场景 C：并发相同请求只产生一笔记录');

  // 场景 D：两个不同内容用同一个请求键
  const keyD = `D-${randomUUID()}`;
  const firstD = await entries.createDailyEntry(owner, { rawInput: '内容甲', requestKey: keyD });
  assert(firstD.outcome === 'created', 'D 第一个内容成功');
  let conflictD = null;
  try {
    await entries.createDailyEntry(owner, { rawInput: '内容乙', requestKey: keyD });
  } catch (error) {
    conflictD = error;
  }
  assert(conflictD !== null, 'D 同键不同内容必须报错');
  assert(conflictD.name === 'EntryIdempotencyConflictError', 'D 错误类型为幂等冲突');
  const rowsD = await client.query('SELECT current_text FROM daily_entries WHERE owner_id=$1 AND request_key=$2', [owner, keyD]);
  assert(rowsD.rows.length === 1 && rowsD.rows[0].current_text === '内容甲', 'D 未静默覆盖，仍是甲');
  ok('场景 D：同键不同内容得到明确 409 冲突，不返回旧内容冒充成功');

  // 场景 E：两个页面同开，A 保存后 B 用旧版本保存
  const baseE = await entries.createDailyEntry(owner, { rawInput: '原始正文', requestKey: `E-${randomUUID()}` });
  const versionE = baseE.entry.entryVersion;
  assert(versionE === 1, 'E 新建记录版本为 1');
  const savedByA = await entries.updateDailyEntry(owner, baseE.entry.id, { currentText: 'A 保存的内容', expectedVersion: versionE });
  assert(savedByA.entryVersion === versionE + 1, 'E A 保存后版本递增');
  let conflictE = null;
  try {
    await entries.updateDailyEntry(owner, baseE.entry.id, { currentText: 'B 用旧版本覆盖', expectedVersion: versionE });
  } catch (error) {
    conflictE = error;
  }
  assert(conflictE !== null, 'E B 用旧版本保存必须报冲突');
  assert(conflictE.name === 'EntryVersionConflictError', 'E 错误类型为版本冲突');
  const detailE = await entries.getDailyEntryDetail(owner, baseE.entry.id);
  assert(detailE.entry.currentText === 'A 保存的内容', 'E A 的内容未被 B 覆盖');
  ok('场景 E：旧版本保存被拒绝，不静默覆盖');

  // 编辑历史与版本推进
  const editCount = (await client.query('SELECT count(*)::int n FROM daily_entry_edits WHERE owner_id=$1 AND entry_id=$2', [owner, baseE.entry.id])).rows[0].n;
  assert(editCount === 1, '修改一次留一条历史');
  ok('编辑历史与版本号同步推进');

  // 失败不清空：非法输入抛错且不落库
  const beforeInvalid = (await client.query('SELECT count(*)::int n FROM daily_entries WHERE owner_id=$1', [owner])).rows[0].n;
  let invalidErr = null;
  try {
    await entries.createDailyEntry(owner, { rawInput: '   ', requestKey: `inv-${randomUUID()}` });
  } catch (error) { invalidErr = error; }
  const afterInvalid = (await client.query('SELECT count(*)::int n FROM daily_entries WHERE owner_id=$1', [owner])).rows[0].n;
  assert(invalidErr !== null, '空正文被拒绝');
  assert(beforeInvalid === afterInvalid, '校验失败零副作用');
  ok('校验失败不落库、不留半条记录');

  // 跨 owner 不能命中别人的 requestKey
  const other = randomUUID();
  await client.query('INSERT INTO users (id) VALUES ($1) ON CONFLICT DO NOTHING', [other]);
  try {
    const crossKey = `X-${randomUUID()}`;
    await entries.createDailyEntry(owner, { rawInput: '我的内容', requestKey: crossKey });
    const cross = await entries.createDailyEntry(other, { rawInput: '别人的内容', requestKey: crossKey });
    assert(cross.outcome === 'created', '其他 owner 复用同一 requestKey 可正常新建');
    assert(cross.entry.id !== baseE.entry.id, '不串到别人的记录');
    ok('requestKey 幂等作用域限于单个 owner');
  } finally {
    await client.query('DELETE FROM habit_activities WHERE owner_id = $1', [other]);
    await client.query('DELETE FROM daily_entries WHERE owner_id = $1', [other]);
    await client.query('DELETE FROM user_settings WHERE owner_id = $1', [other]);
    await client.query('DELETE FROM users WHERE id = $1', [other]);
  }
} finally {
  await client.query('DELETE FROM habit_activities WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM daily_entry_edits WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM daily_entries WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM user_settings WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM users WHERE id = $1', [owner]);
  await client.end();
}

console.log(`\nP13.8.2 幂等回归：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
