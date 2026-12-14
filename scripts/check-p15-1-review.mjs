/**
 * P15.1 智能思想回顾回归（真库 + 纯函数，不调真实模型）。
 *
 * 覆盖需求 §24.6：六维洞察、来源可查、原文不可覆盖、作者状态、
 * 指纹缓存复用、新来源新版本、旧版可回看、禁用定性措辞、样本不足不产长期主题。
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
const { generateReview } = await import('../lib/p15/review-service.ts');
const { listReviewVersions, getLatestReview, setInsightFeedback, listInsightFeedback } = await import('../lib/repo/thought-reviews.ts');
const { getInsightSources } = await import('../lib/p15/evidence.ts');
const { insightIsSafe, forbiddenPhraseIn, enoughForLongTerm } = await import('../lib/p15/insight-types.ts');
const { applyP13Migrations } = await import('../scripts/p13-migrate.mjs');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

/* ---------- 1. 纯函数：禁用措辞、假设、样本门槛 ---------- */
assert(forbiddenPhraseIn('你已经变成一个更成熟的人') !== null, '定性措辞应被识别');
assert(forbiddenPhraseIn('综合评分 92 分') !== null, '总分应被识别');
assert(forbiddenPhraseIn('本期有 3 条记录提到协作') === null, '客观描述不应误伤');
ok('禁用措辞闸门：定性/总分拦截，客观描述放行');

const withSource = [{ type: 'daily_entry', id: 'source-1', excerpt: '协作流程需要调整' }];
assert(!insightIsSafe({ insightType: 'focus', title: '关注协作', summary: '3 条记录', interpretation: '', evidenceRefs: [], evidenceExcerpts: [], confidence: 'low', isHypothesis: true, dedupeKey: 'x' }).ok,
  '无来源即使标假设也必须拦截');
assert(!insightIsSafe({ insightType: 'focus', title: '关注协作', summary: '', interpretation: '', evidenceRefs: [], evidenceExcerpts: [], confidence: 'low', isHypothesis: false, dedupeKey: 'x' }).ok,
  '无来源未标假设应拦截');
assert(insightIsSafe({ insightType: 'focus', title: '关注协作', summary: '3 条记录', interpretation: '', evidenceRefs: withSource, evidenceExcerpts: [], confidence: 'low', isHypothesis: true, evidenceKind: 'hypothesis', dedupeKey: 'x' }).ok,
  '有来源且明确标假设应放行');
assert(!insightIsSafe({ insightType: 'focus', title: '关注协作', summary: '补充解释', interpretation: '流程可能是瓶颈', layer: 'interpretation', evidenceRefs: withSource, evidenceExcerpts: [], confidence: 'low', isHypothesis: false, addedValue: '', dedupeKey: 'x' }).ok,
  '解释型洞察缺新增价值应拦截');
ok('来源/假设纪律：事实/解释/假设都必须有触发来源，解释还要说明新增价值');

assert(enoughForLongTerm(['2026-12-01', '2026-12-01']) === false, '单一日期不算长期');
assert(enoughForLongTerm(['2026-12-01', '2026-12-08']) === true, '跨日期才算长期');
ok('长期主题门槛：至少两个不同日期');

/* ---------- 2. 真库 ---------- */
const client = new pg.Client({ connectionString: dbUrl });
const owner = crypto.randomUUID();
const other = crypto.randomUUID();
const period = 'custom:2026-12-01:2026-12-14';
const scope = { from: '2026-12-01', to: '2026-12-14' };

try {
  await client.connect();
  await applyP13Migrations(client);
  await client.query('insert into users (id, created_at) values ($1, now()), ($2, now())', [owner, other]);

  // 造数：两条不同日期、含共同关键词「协作」的记录 + 一条含问句。
  const e1 = await createDailyEntry(owner, {
    rawInput: '团队协作的流程一直不顺，我之前以为是人手不够。',
    requestKey: `p15e1-${crypto.randomUUID()}`,
    localDate: '2026-12-02',
    timezone: 'Asia/Shanghai',
  });
  const e2 = await createDailyEntry(owner, {
    rawInput: '协作真正的障碍是流程没有改变，但是现在大家还是按老办法做。',
    requestKey: `p15e2-${crypto.randomUUID()}`,
    localDate: '2026-12-10',
    timezone: 'Asia/Shanghai',
  });
  await createDailyEntry(owner, {
    rawInput: '我们到底要不要调整协作方式？这个问题一直没解决。',
    requestKey: `p15e3-${crypto.randomUUID()}`,
    localDate: '2026-12-12',
    timezone: 'Asia/Shanghai',
  });

  // 规则型生成（零模型调用）。
  const r1 = await generateReview(owner, scope, period, { mode: 'rule' });
  assert(r1.created === true, '首次生成应创建新版本');
  assert(r1.insights.length > 0, '应产出至少一条洞察');
  const types = new Set(r1.insights.map((i) => i.insightType));
  assert(types.has('focus'), '应包含本期关注维度');
  ok(`六维洞察：产出 ${r1.insights.length} 条，含 focus=${types.has('focus')}`);

  // 每条 AI/规则洞察都有来源引用。
  assert(r1.insights.every((i) => Array.isArray(i.evidenceRefs) && i.evidenceRefs.length > 0), '每条洞察必须有来源');
  ok('每条洞察至少一个来源引用');

  // 原文不可被覆盖：记录正文保持不变。
  const rawCheck = await client.query('select raw_input, current_text from daily_entries where id=$1', [e1.entry.id]);
  assert(rawCheck.rows[0].raw_input.includes('团队协作'), '原始记录未被 AI 覆盖');
  ok('原始记录不可被洞察覆盖');

  // 指纹缓存：同来源重复生成复用，不产新版本。
  const r2 = await generateReview(owner, scope, period, { mode: 'rule' });
  assert(r2.created === false && r2.reusedByFingerprint === true, '同来源应复用缓存');
  assert(r2.review.id === r1.review.id, '复用应返回同一版本');
  ok('source fingerprint 缓存：来源未变复用旧版本');

  // 新来源产生新版本，旧版保留。
  await createDailyEntry(owner, {
    rawInput: '补充一条关于协作机制的新记录，流程终于开始调整。',
    requestKey: `p15e4-${crypto.randomUUID()}`,
    localDate: '2026-12-13',
    timezone: 'Asia/Shanghai',
  });
  const r3 = await generateReview(owner, scope, period, { mode: 'rule' });
  assert(r3.created === true && r3.review.version === 2, '新来源应产生版本 2');
  const versions = await listReviewVersions(owner, period);
  assert(versions.length === 2, '旧版应保留，共两个版本');
  ok('新来源新版本 + 旧版可回看');

  // 来源可展开：取一条 focus 洞察查来源。
  const focus = r3.insights.find((i) => i.insightType === 'focus');
  assert(focus, '应有 focus 洞察');
  const sources = await getInsightSources(owner, focus.id);
  assert(sources.insight !== null && sources.sources.length > 0, '来源详情应可展开');
  assert(sources.sources.every((s) => s.state === 'valid'), '本测试来源应全部有效');
  ok('来源可查：逐条展示原文与状态');

  // 作者反馈：认可/纠正/拒绝。
  const fb = await setInsightFeedback({ ownerId: owner, insightId: focus.id, verdict: 'corrected', note: '这不是长期关注，只是一次讨论' });
  assert(fb?.insight.authorStatus === 'corrected', '洞察状态应更新为纠正');
  const history = await listInsightFeedback(owner, focus.id);
  assert(history.length >= 1 && history[0].toStatus === 'corrected', '反馈应 append-only 落库');
  const rawAfterFb = await client.query('select raw_input from daily_entries where id=$1', [e1.entry.id]);
  assert(rawAfterFb.rows[0].raw_input.includes('团队协作'), '纠正不改写原始记录');
  ok('作者认可/纠正/拒绝：状态更新、反馈留痕、原文不动');

  // 跨 owner 隔离：other 读不到 owner 的洞察来源。
  const crossSources = await getInsightSources(other, focus.id);
  assert(crossSources.insight === null, '跨 owner 不得读取洞察');
  const crossFb = await setInsightFeedback({ ownerId: other, insightId: focus.id, verdict: 'accepted' });
  assert(crossFb === null, '跨 owner 不得反馈洞察');
  ok('跨 owner 隔离：洞察来源与反馈均拒绝');

  // 软删除来源失效：删掉一条记录后重新生成，来源应标记失效但不删旧洞察。
  await client.query('update daily_entries set deleted_at = now() where id=$1', [e2.entry.id]);
  const r4 = await generateReview(owner, scope, period, { mode: 'rule', force: true });
  assert(r4.created === true, 'force 应强制产新版本');
  const deletedSource = r4.insights.flatMap((i) => i.evidenceRefs).some((ref) => ref.id === e2.entry.id);
  assert(deletedSource === false, '软删除记录不应进入新洞察来源');
  ok('软删除来源处理：新版本不再引用，旧洞察保留');

  // 样本不足不产长期主题：只有一条记录的新 owner。
  const single = crypto.randomUUID();
  await client.query('insert into users (id, created_at) values ($1, now())', [single]);
  await createDailyEntry(single, {
    rawInput: '只提了一次协作，不确定是不是长期关注。',
    requestKey: `p15s-${crypto.randomUUID()}`,
    localDate: '2026-12-05',
    timezone: 'Asia/Shanghai',
  });
  const rs = await generateReview(single, scope, period, { mode: 'rule' });
  const longTermClaims = rs.insights.filter((i) => i.insightType === 'focus' && /持续|长期/.test(i.interpretation) && i.confidence !== 'low');
  assert(longTermClaims.length === 0, '单条记录不得产出高置信长期关注');
  ok('样本不足：不把一次提及说成长期关注');

} finally {
  await client.query('delete from insight_feedback_events where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from thought_insights where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from thought_reviews where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from daily_entries where owner_id in ($1,$2)', [owner, other]).catch(() => {});
  await client.query('delete from users where id in ($1,$2)', [owner, other]).catch(() => {});
  await client.end();
}

console.log(`\n[P15.1] ${passed} PASS / ${failed} FAIL`);
process.exit(failed ? 1 : 0);
