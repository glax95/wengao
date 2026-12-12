/**
 * P9.4 起草质量控制回归（纯函数，不调模型）。
 * 覆盖：结构化任务说明保留必保项/来源/反例、六维检查、TRACE 与忠实度分别评分不给总分、
 *       无来源数字标待确认、检查只给建议不自动覆盖。
 */
import { register } from 'node:module';
register('./ts-test-loader.mjs', import.meta.url);

const { buildDraftTaskSpec, renderTaskSpec, DRAFT_PROMPT_VERSION } = await import('../lib/agent/draft-spec.ts');
const { checkDraft } = await import('../lib/agent/draft-check.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

const ctx = {
  projectId: 'p', stage: 'draft',
  goal: { title: ' confirm 的价值', premise: '确认环节常被跳过', reader: '团队 leader', promise: '讲清原因', boundary: '不编造案例', frameworkName: '现象-机制', frameworkParts: ['现象', '机制'] },
  userWords: [{ value: '我上次带团队发布，确认环节被跳过了', source: 'user', sourceId: 'w1' }],
  corePoints: [{ value: '确认环节被跳过是常态', source: 'user', sourceId: 'c1' }],
  confirmedPoints: [{ value: '跳过确认是因为大家怕显得不信任', source: 'confirmed', sourceId: 'c2' }],
  materials: [{ value: '某研究说确认能降低返工', source: 'knowledge', sourceId: 'k1' }],
  counterEvidence: [{ value: '也有团队确认反而拖慢', source: 'knowledge', sourceId: 'k2' }],
  openQuestions: [],
  avoidExpressions: [{ value: '众所周知', source: 'ai', sourceId: 'a1' }],
  structure: [{ chapterIdx: 1, title: '现象', claim: '确认被跳过', gap: '缺反例' }],
  recentDialogue: [], retrieval: [], driveLevel: 'L3', stageFromRevision: 'draft', aiInferences: [],
};

try {
  // 1) 任务说明：必保项逐字保留、来源带身份、反例与禁用事实齐全
  const spec = buildDraftTaskSpec(ctx);
  assert(spec.mustExpress.includes('确认环节被跳过是常态'), '核心观点逐字进入必表达项');
  assert(spec.mustPreserve.includes('我上次带团队发布，确认环节被跳过了'), '作者原话逐字保留');
  assert(spec.allowedSources.some((s) => s.sourceId === 'k1' && s.source === 'knowledge'), '知识来源带身份与 id');
  assert(spec.counterAndBounds.includes('也有团队确认反而拖慢'), '反例不丢');
  assert(spec.counterAndBounds.includes('众所周知'), '避免表达进入限制条件');
  assert(spec.promptVersion === DRAFT_PROMPT_VERSION && spec.promptVersion.length > 0, 'Prompt 版本非空');
  ok('任务说明：必保原话/来源身份/反例/限制/版本齐全');

  const rendered = renderTaskSpec(spec);
  assert(rendered.includes('我上次带团队发布') && rendered.includes('[knowledge|k1]'), '渲染后原话与来源标注都在');
  assert(rendered.includes('不得新增没有来源的数字'), '禁止捏造事实提示在');
  ok('任务说明渲染：可追溯、有禁止项');

  // 2) 六维检查齐全、TRACE 与忠实度分离、不给总分
  const draft = '确认环节被跳过是常态。我上次带团队发布，确认环节被跳过了。跳过确认是因为大家怕显得不信任。\nTRACE: c1,w1,c2';
  const report = checkDraft(draft, ['c1', 'w1', 'c2'], spec);
  const dims = report.checks.map((c) => c.dimension);
  assert(dims.length === 6 && ['fidelity', 'source', 'omission', 'factRisk', 'logic', 'expression'].every((d) => dims.includes(d)), '六维检查齐全');
  assert('traceScore' in report && 'fidelityNotes' in report, 'TRACE 分数与忠实度笔记分别存在');
  assert(typeof report.traceScore.covered === 'number' && typeof report.traceScore.total === 'number', 'TRACE 是可核对的分数结构');
  assert(!('totalScore' in report) && !('score' in report), '不产生总分（不给总分纪律）');
  ok('六维检查：齐全，TRACE/忠实度分离，无总分');

  // 3) 忠实度：偏离作者确认观点时应提示，不静默通过
  const offDraft = '确认环节其实没必要。\nTRACE: c1';
  const off = checkDraft(offDraft, ['c1'], spec);
  const fidelity = off.checks.find((c) => c.dimension === 'fidelity');
  assert(fidelity && !fidelity.ok && fidelity.evidence.includes('偏离'), '偏离确认观点时忠实度报警');
  assert(fidelity.suggestion.length > 0 && !draft.includes(fidelity.suggestion), '只给建议，不自动改写原文');
  ok('忠实度：偏离给建议、不自动覆盖');

  // 4) 事实风险：无来源数字标待确认，不自动判错为真实
  const riskyDraft = '确认能降低 37% 的返工。\nTRACE: k1';
  const risky = checkDraft(riskyDraft, ['k1'], spec);
  const fact = risky.checks.find((c) => c.dimension === 'factRisk');
  assert(fact && !fact.ok && fact.evidence.includes('37%'), '无来源数字应被标出');
  assert(fact.suggestion.includes('补来源') || fact.suggestion.includes('确认'), '提示补来源或作者确认，不自动标真实');
  ok('事实风险：无来源数字标待确认');

  // 5) 套话检测只给表达建议，不冒充客观错误
  const clicheDraft = '众所周知，确认很重要。确认环节被跳过是常态。跳过确认是因为大家怕显得不信任。我上次带团队发布，确认环节被跳过了。\nTRACE: c1,w1,c2';
  const cliche = checkDraft(clicheDraft, ['c1', 'w1', 'c2'], spec);
  const expr = cliche.checks.find((c) => c.dimension === 'expression');
  assert(expr && !expr.ok && expr.evidence.includes('众所周知'), '套话被检出');
  assert(expr.suggestion.includes('建议') || expr.suggestion.includes('取舍'), '表达问题只作建议');
  ok('表达质量：套话仅作建议');

  console.log('ALL PASS: P9.4 起草质量控制回归通过');
} catch { /* assert 已记录 exitCode */ }
