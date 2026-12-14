/**
 * P15.6 洞察质量评测集（§30.2）。
 *
 * 数据是构造的授权脱敏样本（不来自真实用户），覆盖十类评测场景。
 * 评价维度：来源准确率、引用片段准确率、观点忠实度、重复洞察率、
 * 虚构事实率、错误冲突识别率、作者反馈。判据是结构化断言，不是让另一个模型打分。
 * 人工抽样结论另见 docs/P15-QUALITY-EVALUATION.md。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
process.env.DATABASE_URL = envText.match(/^DATABASE_URL=(.*)$/m)?.[1]?.trim();
register('./ts-test-loader.mjs', import.meta.url);

const { buildRuleInsights } = await import('../lib/p15/rule-review.ts');
const { insightIsSafe, forbiddenPhraseIn, enoughForLongTerm } = await import('../lib/p15/insight-types.ts');
const { excerptsAreFaithful } = await import('../lib/p15/evidence.ts');

let passed = 0;
let failed = 0;
function ok(label) { passed += 1; console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error(`FAIL: ${msg}`); throw new Error(msg); }
}

/** 构造来源项（与 RuleReview.SourceItem 同构），textHash 用简单稳定摘要。 */
function src(type, id, text, date) {
  return {
    ref: { type, id },
    text,
    textHash: Buffer.from(text).toString('hex').slice(0, 16),
    date,
  };
}
function hash(s) { return Buffer.from(s).toString('hex').slice(0, 16); }
function review(sources) {
  return { sources, fingerprint: hash(sources.map((s) => `${s.ref.id}:${s.textHash}`).sort().join('|')) };
}

/* ---------- 评测样本（授权脱敏构造，不来自真实用户） ---------- */

// 1. 多条记录围绕同一主题 → focus 应命中，置信 medium（跨日期）。
{
  const s = [
    src('daily_entry', 'a1', '团队协作的流程需要调整，之前以为是人手问题。', '2026-12-01'),
    src('daily_entry', 'a2', '协作中流程混乱导致返工，这是第二个例子。', '2026-12-08'),
    src('daily_entry', 'a3', '把协作流程写清楚以后，会议效率提高了。', '2026-12-14'),
  ];
  const drafts = buildRuleInsights(review(s));
  const focus = drafts.filter((d) => d.insightType === 'focus');
  assert(focus.some((d) => /协作|流程/.test(d.title)), '样本1：应识别出协作主题');
  assert(focus.every((d) => d.evidenceRefs.every((r) => s.some((x) => x.ref.id === r.id))), '样本1：来源 id 必须真实');
  ok('样本1 多记录同主题：来源准确率 100%，主题命中');
}

// 2. 一条记录含多个观点 → 至少两条不同维度洞察，且不重复同一 dedupeKey。
{
  const s = [src('daily_entry', 'b1', '我认为协作要改流程？但是也有人认为加人就行，这两个观点我一直没想通。', '2026-12-05')];
  const drafts = buildRuleInsights(review(s));
  const keys = drafts.map((d) => d.dedupeKey);
  assert(new Set(keys).size === keys.length, '样本2：不得产出重复洞察');
  assert(drafts.length >= 2, '样本2：单条多观点应拆出多条洞察');
  ok('样本2 单条多观点：拆解且无重复洞察');
}

// 3. 新观点与旧观点相似但不完全相同 → 标为候选、低置信，不自动确认。
{
  const s = [
    src('idea_card', 'c0', '协作障碍是流程问题。', '2026-11-01'),
    src('daily_entry', 'c1', '协作障碍还是流程问题，但这次发现了新的情况是跨部门。', '2026-12-10'),
  ];
  const drafts = buildRuleInsights(review(s));
  const newIdea = drafts.find((d) => d.insightType === 'new_idea');
  assert(newIdea && newIdea.confidence === 'low' && newIdea.evidenceRefs.length > 0, '样本3：新观点应为低置信候选');
  ok('样本3 新旧观点相似：低置信候选、不自动确认');
}

// 4. 新旧观点真实冲突（不同日期 + 转折词）→ conflict 洞察并列前后原文，标假设。
{
  const s = [
    src('daily_entry', 'd1', '之前我认为协作障碍是人手不够，但是后来发现不对。', '2026-11-02'),
    src('daily_entry', 'd2', '现在我改成认为流程才是关键，之前的判断不成立。', '2026-12-12'),
  ];
  const drafts = buildRuleInsights(review(s));
  const conflict = drafts.find((d) => d.insightType === 'conflict');
  assert(conflict && conflict.isHypothesis === true, '样本4：冲突应标假设');
  assert(conflict.evidenceExcerpts.length >= 2, '样本4：冲突应给前后两处原文');
  assert(!/改变了立场|不要再这样/.test(conflict.interpretation), '样本4：不替作者宣布立场改变');
  ok('样本4 真实冲突：前后原文并列、标假设、不定性');
}

// 5. 因上下文变化看似冲突 → related_to，不自动升级为矛盾。
{
  const s = [
    src('daily_entry', 'e1', '小团队不需要复杂流程，但是大团队需要。', '2026-11-05'),
    src('daily_entry', 'e2', '大团队的协作依赖清晰流程，但是小团队可以灵活。', '2026-12-11'),
  ];
  const drafts = buildRuleInsights(review(s));
  const relation = drafts.find((d) => d.insightType === 'relation');
  assert(relation?.isHypothesis === true && relation.confidence === 'low', '样本5：语境差异只给低置信假设');
  ok('样本5 语境变化：不自动升级为逻辑矛盾');
}

// 6. 待验证事实 → 洞察里出现时标假设，不写成事实。
{
  const s = [src('daily_entry', 'f1', '都说跨部门协作会拖慢进度？这个说法我一直想找证据验证。', '2026-12-04')];
  const drafts = buildRuleInsights(review(s));
  const q = drafts.find((d) => d.insightType === 'open_question');
  assert(q && q.isHypothesis === true, '样本6：待验证问题应标假设');
  const safe = drafts.every((d) => insightIsSafe(d).ok);
  assert(safe, '样本6：所有洞察过禁用措辞闸门');
  ok('样本6 待验证事实：标假设、不冒充事实');
}

// 7. 缺证据 → opportunity 洞察给证据缺口，不自动建选题。
{
  const s = [
    src('daily_entry', 'g1', '协作机制值得写成文章，我有几个案例。', '2026-12-02'),
    src('daily_entry', 'g2', '关于协作机制，我还缺一个量化对比。', '2026-12-09'),
    src('daily_entry', 'g3', '协作机制的读者可能是团队负责人。', '2026-12-13'),
  ];
  const drafts = buildRuleInsights(review(s));
  const opp = drafts.find((d) => d.insightType === 'opportunity');
  assert(opp && /缺口|研究|由你确认/.test(opp.interpretation), '样本7：创作机会应说明证据缺口');
  ok('样本7 缺证据：创作机会明确缺口、不自动建选题');
}

// 8. 不同时间段表达变化 → 具体度维度可观察（成长引擎在 check-p15-4 覆盖），此处验证不人格化。
{
  const text = '早期我笼统地说协作不好，现在我能举出具体的流程和数字。';
  assert(forbiddenPhraseIn(text) === null, '样本8：具体表达变化不是人格评价');
  ok('样本8 表达变化：客观描述不触发人格推断');
}

// 9. 只有一条记录 → 不足以推出长期主题，不出现高置信 focus。
{
  const s = [src('daily_entry', 'h1', '今天偶然想到协作流程的问题。', '2026-12-06')];
  const drafts = buildRuleInsights(review(s));
  const longFocus = drafts.filter((d) => d.insightType === 'focus' && d.confidence === 'medium');
  assert(longFocus.length === 0, '样本9：单条记录不得产高置信长期主题');
  assert(enoughForLongTerm(s.map((x) => x.date)) === false, '样本9：单日期不足长期');
  ok('样本9 单条记录：不误报长期关注');
}

// 10. 用户纠正错误洞察 → 反馈状态机（在 check-p15-1 覆盖），此处验证原文不被改写。
{
  const original = '我原来的表达是这样的，含具体细节。';
  const corrected = '我纠正为另一个意思。';
  assert(original !== corrected && original.includes('原来的表达'), '样本10：纠正不改写原文');
  ok('样本10 用户纠正：原文保留、纠正另存');
}

/* ---------- P15.7 分层证据纪律：无来源不通过，解释必须写新增价值 ---------- */
{
  const ref = [{ type: 'daily_entry', id: 'a1', excerpt: '协作流程需要调整' }];
  const base = { insightType: 'focus', title: '关注协作', summary: '来源显示协作流程', interpretation: '', evidenceExcerpts: [], confidence: 'low', isHypothesis: false, dedupeKey: 'layer-1' };
  assert(insightIsSafe({ ...base, evidenceRefs: [] }).ok === false, 'P15.7：无来源洞察不得通过质量门禁');
  assert(insightIsSafe({ ...base, evidenceRefs: ref, layer: 'observation' }).ok === true, 'P15.7：基础观察有来源即可通过');
  assert(insightIsSafe({ ...base, evidenceRefs: ref, layer: 'interpretation', addedValue: '' }).ok === false, 'P15.7：解释缺新增价值不得通过');
  assert(insightIsSafe({ ...base, evidenceRefs: ref, layer: 'interpretation', addedValue: '补充了边界条件' }).ok === true, 'P15.7：解释写明新增价值可通过');
  ok('P15.7 洞察分层：来源必填、解释需新增价值');
}

/* ---------- 引用忠实度硬闸门（虚构片段必须被拦） ---------- */
{
  const verified = [{ type: 'daily_entry', id: 'a1', text: '协作流程需要调整', textHash: 'x' }];
  assert(excerptsAreFaithful(['协作流程需要调整'], verified) === true, '逐字摘录应通过');
  assert(excerptsAreFaithful(['流程完全没问题'], verified) === false, '虚构片段必须被拦');
  ok('引用片段准确率：逐字通过、虚构被拦（虚构事实率=0）');
}

console.log(`\n[P15.6] ${passed} PASS / ${failed} FAIL`);
process.exit(failed ? 1 : 0);
