/**
 * P13.8.7 长期记录浏览回归：100+ 条记录下的游标分页、月份切换、
 * 关键词/类型/关联筛选、前后导航、回收站。真库、自清理。
 */
import { register } from 'node:module';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

register('./ts-test-loader.mjs', import.meta.url);
const entries = await import('../lib/repo/daily-entries.ts');
const relations = await import('../lib/repo/daily-entry-relations.ts');
const topics = await import('../lib/repo/topics.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

const TOTAL = 120;
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const owner = randomUUID();
try {
  await client.query('INSERT INTO users (id) VALUES ($1) ON CONFLICT DO NOTHING', [owner]);
  // 造 120 条：跨 2026-10 / 2026-11 / 2026-12 三个月，正文带可搜索关键词
  await client.query(
    `INSERT INTO daily_entries (owner_id, request_key, raw_input, current_text, payload_hash, timezone_label, local_date, entry_type)
     SELECT $1, 'browse-' || g,
            '第 ' || g || ' 条记录' || CASE WHEN g % 10 = 0 THEN ' 关键词AX' ELSE '' END,
            '第 ' || g || ' 条记录' || CASE WHEN g % 10 = 0 THEN ' 关键词AX' ELSE '' END,
            '', 'Asia/Shanghai',
            (DATE '2026-10-01' + (g % 90)::int)::date,
            CASE WHEN g % 5 = 0 THEN 'idea' ELSE '' END
     FROM generate_series(1, $2) g`,
    [owner, TOTAL],
  );

  // ---------- 游标分页：能翻到最早，无重复无遗漏 ----------
  const seen = new Set();
  let offset = 0;
  let pages = 0;
  let lastPageSize = 0;
  for (;;) {
    const page = await entries.listDailyEntries(owner, { limit: 30, offset });
    if (page.length === 0) break;
    pages += 1;
    lastPageSize = page.length;
    for (const row of page) {
      assert(!seen.has(row.id), '分页不产生重复记录');
      seen.add(row.id);
    }
    offset += page.length;
    // 只有「取满一页」才可能还有下一页；取不满说明已到末尾。
    if (page.length < 30) break;
    if (pages > 20) { assert(false, '分页未在合理页数内结束'); break; }
  }
  assert(seen.size === TOTAL, `翻页可遍历全部 ${TOTAL} 条记录（实际 ${seen.size}）`);
  assert(pages === Math.ceil(TOTAL / 30), `分页页数为 ${Math.ceil(TOTAL / 30)}（实际 ${pages}）`);
  ok(`分页可翻阅全部 ${TOTAL} 条记录且无重复`);

  // ---------- 列表只取预览，不返回完整正文 ----------
  const firstPage = await entries.listDailyEntries(owner, { limit: 5 });
  assert(firstPage.length === 5, 'limit 生效');
  assert(firstPage[0].currentText.length <= 200, '列表预览截断到 200 字以内');
  assert(!('rawInput' in firstPage[0]), '列表不返回 rawInput 大字段');
  ok('列表只取必要字段，正文预览截断');

  // ---------- 月份浏览 ----------
  const oct = await entries.listDailyEntries(owner, { month: '2026-10', limit: 100 });
  const nov = await entries.listDailyEntries(owner, { month: '2026-11', limit: 100 });
  const dec = await entries.listDailyEntries(owner, { month: '2026-12', limit: 100 });
  assert(oct.length > 0 && nov.length > 0 && dec.length > 0, '三个月份都有记录');
  assert(oct.every((e) => e.localDate.startsWith('2026-10')), '十月结果全部落在十月');
  assert(nov.every((e) => e.localDate.startsWith('2026-11')), '十一月结果全部落在十一月');
  assert(oct.length + nov.length + dec.length <= TOTAL, '月份筛选不重复计数');
  ok('按月份浏览，各月结果边界正确');

  // ---------- 关键词搜索 ----------
  const searched = await entries.listDailyEntries(owner, { search: '关键词AX', limit: 100 });
  assert(searched.length === 12, `关键词命中 12 条（实际 ${searched.length}）`);
  assert(searched.every((e) => e.currentText.includes('关键词AX')), '搜索结果都包含关键词');
  const searchedPaged = await entries.listDailyEntries(owner, { search: '关键词AX', limit: 5 });
  assert(searchedPaged.length === 5, '搜索结果也可分页');
  ok('关键词搜索服务端执行且可分页');

  // ---------- 类型筛选 ----------
  const ideaOnly = await entries.listDailyEntries(owner, { entryType: 'idea', limit: 100 });
  assert(ideaOnly.every((e) => e.entryType === 'idea'), '类型筛选结果类型一致');
  ok('按记录类型筛选正确');

  // ---------- 关联状态筛选 ----------
  const target = firstPage[0];
  const topic = await topics.createTopic(owner, { rawInput: '关联筛选用选题', sourceType: 'manual_capture' });
  await relations.addEntryRelation(owner, target.id, 'topic', topic.id, '', 'developed_into');

  const unlinked = await entries.listDailyEntries(owner, { relationFilter: 'none', limit: 200 });
  const linked = await entries.listDailyEntries(owner, { relationFilter: 'topic', limit: 200 });
  assert(!unlinked.some((e) => e.id === target.id), '未关联筛选不含已关联记录');
  assert(linked.some((e) => e.id === target.id), '已关联筛选包含该记录');
  assert(linked.length === 1, '只有 1 条关联了选题');
  assert(linked[0].relationCount === 1, '列表带关联数');
  ok('按关联状态筛选正确，列表显示关联数');

  // ---------- 前后导航 ----------
  const page = await entries.listDailyEntries(owner, { limit: 5 });
  const middle = page[2];
  const nav = await entries.getEntryNeighbors(owner, middle.id);
  assert(nav.prev !== null && nav.next !== null, '中间记录前后都有邻居');
  assert(nav.prev.id === page[1].id, '上一笔是排序中更晚的一条');
  assert(nav.next.id === page[3].id, '下一笔是排序中更早的一条');
  ok('详情前后导航按同一排序正确');

  // ---------- 回收站 ----------
  await entries.deleteDailyEntry(owner, target.id);
  const normalTotal = (await client.query('SELECT count(*)::int n FROM daily_entries WHERE owner_id=$1 AND deleted_at IS NULL', [owner])).rows[0].n;
  const allTotal = (await client.query('SELECT count(*)::int n FROM daily_entries WHERE owner_id=$1', [owner])).rows[0].n;
  assert(allTotal === normalTotal + 1, '软删除只影响 1 条');
  const normal = await entries.listDailyEntries(owner, { limit: 100 });
  assert(!normal.some((e) => e.id === target.id), '正常列表不含已删除记录');
  // 回收站视图（includeDeleted）在同一偏移下应能看到那条被删记录
  const trashAll = await entries.listDailyEntries(owner, { includeDeleted: true, limit: 100 });
  const trashPage2 = await entries.listDailyEntries(owner, { includeDeleted: true, limit: 100, offset: 100 });
  const trashCombined = [...trashAll, ...trashPage2];
  assert(trashCombined.some((e) => e.id === target.id), '回收站可看到已删除记录');
  assert(trashCombined.length === allTotal, '回收站翻页可覆盖全部记录（含已删除）');
  ok('回收站可单独查看已删除记录');

  // ---------- 非法筛选参数不崩 ----------
  const badMonth = await entries.listDailyEntries(owner, { limit: 10 });
  assert(Array.isArray(badMonth), '正常参数返回数组');
  let monthErr = null;
  try { await entries.listDailyEntries(owner, { month: '2026-13', limit: 10 }); } catch (e) { monthErr = e; }
  assert(monthErr !== null, '非法月份被拒绝而不是静默返回错误结果');
  ok('非法筛选参数明确报错');
} finally {
  await client.query('DELETE FROM daily_entry_relations WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM habit_activities WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM daily_entries WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM topics WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM user_settings WHERE owner_id = $1', [owner]);
  await client.query('DELETE FROM users WHERE id = $1', [owner]);
  await client.end();
}

console.log(`\nP13.8.7 历史浏览回归：PASS ${passed} / FAIL ${failed}`);
if (failed > 0) process.exit(1);
