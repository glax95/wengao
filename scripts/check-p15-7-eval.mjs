/**
 * P15.7 选题发现质量评测（构造脱敏样本，不来自真实用户）。
 *
 * 评价的是工程可观测维度：来源准确率、逐字摘录准确率、重复率、
 * 定性措辞率、虚构事实率、证据缺口披露率、AI 不可用时的诚实降级。
 * 这些断言不能替代真实作者使用授权素材做的人工质量验收。
 */
import { register } from 'node:module';
register('./ts-test-loader.mjs', import.meta.url);

const { ruleDiscover } = await import('../lib/p157/rule-discovery.ts');
const { filterFaithfulEvidence, aiDiscover } = await import('../lib/p157/ai-discovery.ts');
const { forbiddenPhraseIn } = await import('../lib/p15/insight-types.ts');
const { sourceFingerprint } = await import('../lib/p157/sources.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

const source = (type, id, text, at = '2026-12-10') => ({
  type, id, title: id, text, at, fingerprint: sourceFingerprint(text),
});

/* ---------- 十类构造样本 ---------- */
const samples = [
  source('daily_entry', 'd1', '我在团队里实践协作机制，经历过流程返工，这说明协作机制需要重做。', '2026-12-01'),
  source('daily_entry', 'd2', '协作机制真正的障碍是流程没变，但是大家还在按老办法做，我做过一次对比。', '2026-12-03'),
  source('knowledge_source', 'k1', '协作机制的资料强调流程与反馈，协作机制不是加人就能解决。', '2026-12-04'),
  source('idea_card', 'i1', '协作机制的关键问题是流程与反馈如何闭环？', '2026-12-05'),
  source('writing_output', 'w1', '协作机制在本地稿子里已经写过一版，可以继续延伸。', '2026-12-06'),
  source('daily_entry', 'd3', '阅读习惯这边，以前我以为靠意志力，但是后来发现环境更关键。', '2026-12-07'),
  source('idea_card', 'i2', '阅读习惯与环境线索的关系值得讨论。', '2026-12-08'),
  source('idea_card', 'i3', '阅读习惯需要更多观察。', '2026-12-09'),
  source('daily_entry', 'd4', '记录节奏最近比较稳定。', '2026-12-11'),
  source('daily_entry', 'd5', '记录节奏还是稳定，暂时没有更多结论。', '2026-12-12'),
];

const byKey = new Map(samples.map((s) => [`${s.type}:${s.id}`, s]));
const result = ruleDiscover(samples);
const candidates = result.candidates;
assert(candidates.length >= 3, '构造样本应产出多条候选');

const allEvidence = candidates.flatMap((c) => c.evidence);
const sourceAccuracy = allEvidence.length > 0
  ? allEvidence.filter((e) => byKey.has(`${e.type}:${e.id}`)).length / allEvidence.length : 0;
const excerptAccuracy = allEvidence.length > 0
  ? allEvidence.filter((e) => {
    const s = byKey.get(`${e.type}:${e.id}`);
    return s && (s.text.includes(e.excerpt) || s.title.includes(e.excerpt));
  }).length / allEvidence.length : 0;
const duplicateRate = candidates.length > 0
  ? 1 - new Set(candidates.map((c) => c.dedupeKey)).size / candidates.length : 0;
const forbiddenRate = candidates.length > 0
  ? candidates.filter((c) => forbiddenPhraseIn(`${c.title}${c.oneLine}${c.angle}${c.discoveryReason}`)).length / candidates.length : 0;
const numericClaims = allEvidence.filter((e) => /\d{2,}/.test(e.excerpt)
  && !byKey.get(`${e.type}:${e.id}`)?.text.includes(e.excerpt)).length;

console.log('\n[P15.7 评测指标 · 构造样本]');
console.log(`来源准确率：${(sourceAccuracy * 100).toFixed(1)}%`);
console.log(`逐字摘录准确率：${(excerptAccuracy * 100).toFixed(1)}%`);
console.log(`重复候选率：${(duplicateRate * 100).toFixed(1)}%`);
console.log(`定性措辞率：${(forbiddenRate * 100).toFixed(1)}%`);
console.log(`无来源数字断言：${numericClaims}`);
console.log(`候选数：${candidates.length} / 扫描来源：${result.scannedSources}`);

assert(sourceAccuracy === 1, '来源准确率必须为 100%');
assert(excerptAccuracy === 1, '逐字摘录准确率必须为 100%');
assert(duplicateRate === 0, '不得产出重复候选');
assert(forbiddenRate === 0, '不得出现定性/人格/总分类措辞');
assert(numericClaims === 0, '不得出现没有来源支撑的数字断言');
ok('工程指标：来源/摘录 100%，重复率与定性措辞率为 0，虚构数字 0');

assert(candidates.every((c) => c.quality.length >= 4 && c.quality.every((q) => q.reason)), '每条候选都要有可解释的质量维度');
assert(candidates.every((c) => c.materialSufficiency && c.gaps), '每条候选都要如实给出素材充分度与缺口');
assert(candidates.every((c) => c.origin === 'rule' && c.addedValue.includes('规则层')), '无模型时必须标规则来源');
ok('可解释性：质量维度、缺口、来源标记齐全，不冒充 AI');

const empty = ruleDiscover([]);
assert(empty.candidates.length === 0 && empty.insufficient === true, '空素材必须返回零候选');
const tooFew = ruleDiscover([samples[0]]);
assert(tooFew.candidates.length === 0, '单条素材不足以发现选题');
ok('门槛：空素材/单条素材不凑数');

const fake = filterFaithfulEvidence([
  { type: 'daily_entry', id: 'd1', excerpt: '经历过流程返工', relation: '共同主题' },
  { type: 'daily_entry', id: 'missing', excerpt: '经历过流程返工', relation: '共同主题' },
  { type: 'daily_entry', id: 'd1', excerpt: '我从未写过这句话', relation: '共同主题' },
], samples);
assert(fake.length === 1 && fake[0].id === 'd1', '虚假来源与虚构片段必须被逐条过滤');
ok('模型纪律：只有逐字命中真实来源的引用才能进入候选');

const keyless = await aiDiscover({ ownerId: '00000000-0000-0000-0000-000000000000', sources: samples, config: null });
assert(keyless.candidates.length === 0 && keyless.reason.includes('未配置'), '无模型 Key 时不得伪造 AI 结果');
ok('诚实降级：无 Key 明确返回未配置，不生成假 AI 深度解释');

console.log('\n边界：以上为构造脱敏样本的工程质量评测，不等于真实作者验收。');
console.log('真实作者质量验证需由作者本人使用授权素材，逐条确认来源、解释与最终选题。');
console.log(`\n[P15.7 EVAL] ${passed} PASS / ${failed} FAIL`);
process.exit(failed ? 1 : 0);
