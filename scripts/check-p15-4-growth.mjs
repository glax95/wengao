/**
 * P15.4 个性化成长反馈回归（真库）。
 *
 * 覆盖需求 §27.5：可追溯到具体时期/作品、评价标准一致、不按数量判成长、
 * 可纠正与隐藏、来源分离、无数据不编造、不推断人格。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
const dbUrl = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
if (!dbUrl) { console.error('FAIL: 无 DATABASE_URL'); process.exit(1); }
process.env.DATABASE_URL = dbUrl;
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const { createDailyEntry } = await import('../lib/repo/daily-entries.ts');
const { generateGrowthReport, computeGrowthDimensions } = await import('../lib/p15/growth.ts');
const { saveGrowthReport, getLatestGrowthReport, setDimensionHidden, visibleDimensions } = await import('../lib/repo/growth-reports.ts');
const { forbiddenPhraseIn } = await import('../lib/p15/insight-types.ts');
const { applyP13Migrations } = await import('../scripts/p13-migrate.mjs');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

/* ---------- 1. 纯函数：不人格推断、不给总分 ---------- */
assert(forbiddenPhraseIn('你变得更成熟了') !== null, '定性成长评价应被拦截');
assert(forbiddenPhraseIn('综合成长评分 88 分') !== null, '总分应被拦截');
assert(forbiddenPhraseIn('两期都出现协作主题') === null, '客观对比不误伤');
ok('表达纪律：定性/总分拦截，客观对比放行');

/* ---------- 2. 真库 ---------- */
const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const other = crypto.randomUUID();

try {
  await client.connect();
  await applyP13Migrations(client);
  await client.query('insert into users (id, created_at) values ($1, now()), ($2, now())', [owner, other]);

  const rows = [
    ['早期协作主要靠增加人手，我以为是人数不够。|2026-11-03', '2026-11-03'],
    ['比如上次项目因为流程混乱延了两周，这是个具体案例。|2026-11-10', '2026-11-10'],
    ['协作其实有边界，并不是所有团队都适用同一套流程。|2026-11-18', '2026-11-18'],
    ['本期协作流程改造有数据支撑，结果显示返工减少。|2026-12-05', '2026-12-05'],
    ['例如调整流程后，比如上周会议效率提升，这是具体例子。|2026-12-12', '2026-12-12'],
    ['但是流程改造也有前提，反例是小团队不需要这么复杂。|2026-12-13', '2026-12-13'],
  ];
  for (const [text, date] of rows) {
    await createDailyEntry(owner, {
      rawInput: text.split('|')[0], requestKey: `p154-${crypto.randomUUID()}`,
      localDate: date, timezone: 'Asia/Shanghai',
    });
  }

  // 生成成长报告：对比两个真实时间段。
  const gen = await generateGrowthReport({
    ownerId: owner, periodFrom: '2026-12-01', periodTo: '2026-12-14',
    compareFrom: '2026-11-01', compareTo: '2026-11-30',
  });
  assert(gen.degraded === false && gen.dimensions.length > 0, '有两期数据应产出维度');
  assert(gen.dimensions.some((d) => d.key === 'expression_specificity'), '应含表达具体度维度');
  ok(`跨期对比：产出 ${gen.dimensions.length} 个可观察维度`);

  // 每项有前后例子、来源、方法与仍需探索部分。
  for (const d of gen.dimensions) {
    assert(d.method.length > 0 && d.openPart.length > 0, `${d.key} 应给出计算方式与待探索部分`);
    assert(d.before.period && d.after.period, `${d.key} 应标注对比时期`);
  }
  ok('可追溯：每维含时期、计算方式、仍需探索部分');

  // 来源分离：系统统计型报告明确标注 sourceKind。
  const saved = await saveGrowthReport({
    ownerId: owner, periodFrom: '2026-12-01', periodTo: '2026-12-14',
    sourceKind: 'system', dimensions: gen.dimensions, sourceFingerprint: gen.fingerprint,
  });
  assert(saved.report.sourceKind === 'system', '报告来源类型应明确');
  ok('评价来源分离：报告标注 system，不冒充读者反馈');

  // 指纹缓存：同来源复用。
  const saved2 = await saveGrowthReport({
    ownerId: owner, periodFrom: '2026-12-01', periodTo: '2026-12-14',
    sourceKind: 'system', dimensions: gen.dimensions, sourceFingerprint: gen.fingerprint,
  });
  assert(saved2.reused === true && saved2.report.id === saved.report.id, '同来源指纹应复用报告');
  ok('指纹缓存：来源未变复用报告');

  // 隐藏维度：只改展示，不改数据。
  const hidden = await setDimensionHidden(owner, saved.report.id, 'expression_specificity', true);
  assert(hidden && hidden.hiddenDimensions.includes('expression_specificity'), '维度应被隐藏');
  const visible = visibleDimensions(hidden);
  assert(!visible.some((d) => d.key === 'expression_specificity'), '隐藏维度不下发');
  const allStored = (await client.query('select dimensions from growth_reports where id=$1', [saved.report.id])).rows[0].dimensions;
  assert(Array.isArray(allStored) && allStored.length === gen.dimensions.length, '隐藏不删除报告数据');
  ok('维度隐藏：只影响展示、不删原始数据');

  // 不因记录数量多判成长：维度描述里没有「成长更好/更成熟」。
  const allText = JSON.stringify(gen.dimensions);
  assert(!/成长更好|更成熟|进步巨大|退步/.test(allText), '不按数量下成长结论');
  ok('不按记录数量判成长：无笼统定性结论');

  // 数据不足不编造：other 没有任何记录。
  const empty = await generateGrowthReport({
    ownerId: other, periodFrom: '2026-12-01', periodTo: '2026-12-14',
    compareFrom: '2026-11-01', compareTo: '2026-11-30',
  });
  assert(empty.degraded === true && empty.dimensions.length === 0, '无数据应降级为空、不编造');
  ok('无数据降级：明确说明无法对比，不编造变化');

  // 跨 owner 隔离：other 读不到 owner 报告。
  const cross = await getLatestGrowthReport(other, '2026-12-01', '2026-12-14');
  assert(cross === null, '跨 owner 不得读报告');
  const crossHide = await setDimensionHidden(other, saved.report.id, 'recurring_themes', true);
  assert(crossHide === null, '跨 owner 不得改报告');
  ok('跨 owner 隔离：报告读取与隐藏均拒绝');

} finally {
  await client.query('delete from growth_reports where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from daily_entries where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from users where id in ($1,$2)', [owner, other]).catch(() => {});
  await client.end();
}

console.log(`\n[P15.4] ${passed} PASS / ${failed} FAIL`);
process.exit(failed ? 1 : 0);
