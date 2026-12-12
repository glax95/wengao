import { isConfigured, type ChatMessage, type LLMConfig } from '@/lib/llm/client';
import { promptDigest } from '@/lib/llm/endpoint-security';
import { invokeModel, invokeStatusOf } from '@/lib/llm/invoke';
import { checkChapter } from '@/lib/standard/gates';
import { filterDrafts } from '@/lib/coach/engine';
import { containsFabricatedNumber } from '@/lib/agent/retrospective';
import { untrustedSystemRule, wrapUntrustedData } from '@/lib/agent/untrusted';
import type { EditorialRule } from '@/lib/standard/rules';
import type { WorkMetricRow } from '@/lib/db/schema';

/**
 * P5 消融实验引擎（独立路径，不复用 runTurn 的起草分支）。
 *
 * 纪律：
 * - 一次只关一条规则；生成后检测其他规则是否也变了，变了标 multiVariable=true 且结论不可归因。
 * - 对照版本必须带 source=ai + trace 才落库；空 trace 不落库。
 * - AI 评价只是 model-opinion，附固定不确定性话术，不给总分、不冒充客观结论。
 * - 模型未配置/额度不足/失败一律降级，不伪造 AI 分析。
 *
 * P6.1：所有模型调用统一走 invokeModel（占额/重试/审计/退款）；
 * provenance 复用 invokeModel 回传的 promptHash 与状态映射，不再各算一套哈希。
 */

export type ChapterSource = { idx: number; title: string; claim: string; body: string };
export type RuleForExperiment = EditorialRule & { enabled: boolean };

export type ExperimentDesign = {
  ruleId: string;
  ruleName: string;
  hypothesis: string;
  /** 目标规则在原文中的可观察迹象，用于生成提示与多变量检测 */
  evidenceHints: string[];
};

/** 各规则的消融假设与可观察迹象（确定性，不调模型）。 */
const ABLATION_HINTS: Record<string, { hypothesis: string; hints: string[] }> = {
  claim: { hypothesis: '关闭「观点先行」后，开头是否更自然、但主旨是否变模糊', hints: ['本章要点', '观点'] },
  evidence: { hypothesis: '关闭「论据充分」后，文章是否更简洁、但说服力是否下降', hints: ['例如', '比如', '数据', '案例'] },
  boundary: { hypothesis: '关闭「边界清晰」后，论述是否更放开、但严谨度是否下降', hints: ['但', '不过', '除非', '例外'] },
  structure: { hypothesis: '关闭「结构清晰」后，行文是否更自由、但读者是否更难跟随', hints: ['##', '首先', '其次', '最后'] },
  ai_tone: { hypothesis: '关闭「AI 腔检测」后，表达是否更有个人味、但专业感是否下降', hints: ['值得注意的是', '总而言之', '综上所述'] },
};

/** 生成实验设计：目标规则必须启用，否则拒绝（不给用户无关实验）。 */
export function designExperiment(
  rule: RuleForExperiment,
  chapter: ChapterSource,
): ExperimentDesign {
  if (!rule.enabled) throw new Error('这条规则当前未启用，无需消融');
  if (!chapter.body.trim()) throw new Error('先写一段正文再实验');
  const preset = ABLATION_HINTS[rule.id];
  const hypothesis = preset?.hypothesis ?? `关闭「${rule.name}」后，文章的表达与逻辑会怎样变化`;
  const hints = preset?.hints ?? [rule.name];
  return { ruleId: rule.id, ruleName: rule.name, hypothesis, evidenceHints: hints };
}

/**
 * 确定性触发：判断当前章节是否值得提示做实验（Q14=A，不调模型）。
 * 只在明显命中目标规则的迹象时返回建议，且一次最多一条，避免频繁打扰。
 */
export function findExperimentOpportunity(
  rules: RuleForExperiment[],
  chapter: ChapterSource,
): { rule: RuleForExperiment; reason: string } | null {
  if (!chapter.body.trim()) return null;
  const enabled = rules.filter((r) => r.enabled);
  // 案例密度：论据类规则启用且正文案例标记偏多，提示"减少案例"实验。
  const evidenceRule = enabled.find((r) => r.id === 'evidence' || r.id === 'book-evidence');
  if (evidenceRule) {
    const cases = (chapter.body.match(/例如|比如|案例|数据显示|研究表明/g) ?? []).length;
    if (cases >= 3) {
      return {
        rule: evidenceRule,
        reason: `这篇文章出现了 ${cases} 处案例标记，可以试试减少案例密度，看是否更简洁。`,
      };
    }
  }
  // 结构密度：小标题过多，提示结构消融。
  const structureRule = enabled.find((r) => r.id === 'structure');
  if (structureRule) {
    const heads = (chapter.body.match(/^##\s/gm) ?? []).length;
    if (heads >= 4) {
      return {
        rule: structureRule,
        reason: `这篇文章有 ${heads} 个小标题，可以试试减少分段，看是否更连贯。`,
      };
    }
  }
  return null;
}

export type VariantResult = {
  ok: boolean;
  body: string;
  trace: string[];
  multiVariable: boolean;
  degraded: boolean;
  reason: string;
  /** P6-3 溯源：只含模型名/哈希/摘要，不含完整 Prompt 与明文 Key */
  provenance?: {
    model: string;
    provider: string;
    promptHash: string;
    params: Record<string, unknown>;
    conditions: Record<string, unknown>;
    generationStatus: string;
  };
};

/**
 * 生成实验版本 B：基于原章内容、结构与素材，只关目标规则。
 * 生成失败/无配置/额度不足时降级，body 为空且 degraded=true，不落库、不冒充。
 */
export async function generateVariant(input: {
  ownerId: string;
  projectId: string;
  config: LLMConfig | null;
  design: ExperimentDesign;
  chapter: ChapterSource;
  ideaIds: string[];
  /** P6.1：素材正文与出处；不能只给 id，否则模型没有可引用的依据 */
  ideas?: Array<{ id: string; content: string; source: string; sourceRef: string }>;
  /** P6.1：实验关联的作品，用于传播维度只取该作品的真实指标 */
  workId?: string | undefined;
  fetchImpl?: typeof fetch | undefined;
  signal?: AbortSignal | undefined;
}): Promise<VariantResult> {
  const fail = (reason: string, degraded = true, status = 'failed', promptHash = ''): VariantResult => ({
    ok: false,
    body: '',
    trace: [],
    multiVariable: false,
    degraded,
    reason,
    provenance: {
      model: input.config?.model ?? '',
      provider: input.config?.provider ?? '',
      promptHash,
      params: {},
      conditions: {
        ideaCount: input.ideaIds.length,
        chapterIdx: input.chapter.idx,
        ...(input.workId ? { workId: input.workId } : {}),
      },
      generationStatus: status,
    },
  });
  if (!isConfigured(input.config)) return fail('模型未接入，本次只能手动对照', true, 'degraded');
  if (input.ideaIds.length === 0) return fail('没有可引用的素材，先存几条观点再实验', true, 'degraded');

  const ideaById = new Map((input.ideas ?? []).map((item) => [item.id, item]));
  const sources = input.ideaIds.map((id, i) => {
    const idea = ideaById.get(id);
    if (!idea) return `[${i + 1}] id=${id}（未取到素材正文，不能作为依据）`;
    const origin = idea.sourceRef ? idea.sourceRef : '作者原话';
    const value = idea.content.replace(/\s+/g, ' ').slice(0, 240);
    // 旁路也不能让外部资料直接挤进 user prompt：知识/外部来源放进不可信数据块。
    const body = idea.source === 'knowledge' || idea.source === 'external'
      ? wrapUntrustedData({ kind: idea.source, sourceRef: idea.sourceRef || id, content: value })
      : value;
    return `[${i + 1}] id=${id} (${idea.source}) ${body}（出处：${origin}）`;
  }).join('\n');
  const system = [
    '你是写作实验助手。基于同一份内容与素材生成一个对照版本，只关闭目标规则，其余主题、观点、素材与结构尽量不变。',
    '严禁新增素材里没有的事实、案例、数字、引用。不要写"实验证明"这类结论。',
    '末尾另起一行写 TRACE: 素材id,素材id（只填真正用到的；没有可用素材就写 TRACE: 无）。',
    `本次要关闭的规则：${input.design.ruleName}。假设：${input.design.hypothesis}`,
    untrustedSystemRule(),
  ].join('\n');
  const user = [
    `原文标题：${input.chapter.title}`,
    `本章要点：${input.chapter.claim}`,
    '原文正文：',
    input.chapter.body,
    '',
    '可用素材编号（含正文与出处）：',
    sources,
  ].join('\n');

  const messages: ChatMessage[] = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
  const fallbackHash = promptDigest(messages);

  const invoked = await invokeModel({
    ownerId: input.ownerId,
    projectId: input.projectId,
    purpose: 'ablation-generate',
    config: input.config!,
    messages,
    params: {
      temperature: input.config!.temperature,
      maxTokens: input.config!.maxTokens,
      targetRule: input.design.ruleId,
      ideaCount: input.ideaIds.length,
      ...(input.workId ? { workId: input.workId } : {}),
    },
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  });

  if (invoked.kind !== 'success') {
    const status = invoked.kind === 'unconfigured' || invoked.errorKind === 'rate' ? 'degraded' : 'failed';
    return fail(invoked.reason ?? invokeStatusOf(invoked.kind), true, status, invoked.promptHash || fallbackHash);
  }

  const marker = /TRACE:\s*([^\n]+)/i.exec(invoked.text);
  const rawIds = marker?.[1]?.trim() ?? '';
  const body = (marker ? invoked.text.slice(0, marker.index) : invoked.text).trim();
  if (!body) {
    await invoked.markBusinessInvalid('模型这次没有给出可用正文');
    return fail('模型这次没有给出可用正文，本次不落库', true, 'failed', invoked.promptHash);
  }
  if (!marker || rawIds === '无' || rawIds === '无。') {
    await invoked.markBusinessInvalid('模型没有给出可溯源的 TRACE');
    return fail('模型没有给出可溯源的 TRACE，本次不落库', true, 'failed', invoked.promptHash);
  }
  const valid = new Set(input.ideaIds);
  const trace = [...new Set(rawIds.split(/[,，\s]+/).filter((id) => valid.has(id)))];
  if (trace.length === 0) {
    await invoked.markBusinessInvalid('TRACE 引用的素材不存在');
    return fail('TRACE 引用的素材不存在，本次不落库', true, 'failed', invoked.promptHash);
  }
  // 独立闸门：草稿必须带有效 trace，且不能因驾驶等级放宽。
  const safe = filterDrafts([
    { text: body, source: 'ai', trace, role: 'writing-editor', chapterIdx: input.chapter.idx },
  ]);
  if (safe.length === 0) {
    await invoked.markBusinessInvalid('草稿未通过来源闸门');
    return fail('草稿未通过来源闸门，本次不落库', true, 'failed', invoked.promptHash);
  }
  // 多变量检测：对照版本里出现别的规则强迹象即标不可归因。
  const multiVariable = detectMultiVariable(body, input.design.ruleId, input.ideaIds);
  return {
    ok: true,
    body: safe[0]!.text,
    trace,
    multiVariable,
    degraded: false,
    reason: '',
    provenance: {
      model: input.config!.model,
      provider: input.config!.provider,
      promptHash: invoked.promptHash,
      params: { temperature: input.config!.temperature, maxTokens: input.config!.maxTokens },
      conditions: {
        ideaCount: input.ideaIds.length,
        chapterIdx: input.chapter.idx,
        targetRule: input.design.ruleId,
        multiVariable,
        ...(input.workId ? { workId: input.workId } : {}),
      },
      // 实验溯源沿用 P6-3 的 'ok' 口径；审计表仍用 invokeModel 的 success 状态。
      generationStatus: invoked.kind === 'success' ? 'ok' : invokeStatusOf(invoked.kind),
    },
  };
}

/** 检测是否同时改变了目标以外的规则迹象（保守判定：宁可标多变量，不误判归因）。 */
function detectMultiVariable(body: string, targetRuleId: string, ideaIds: string[]): boolean {
  let extraSignals = 0;
  for (const [ruleId, preset] of Object.entries(ABLATION_HINTS)) {
    if (ruleId === targetRuleId) continue;
    const hits = preset.hints.reduce((sum, hint) => sum + (body.includes(hint) ? 1 : 0), 0);
    if (hits >= 2) extraSignals += 1;
  }
  // 正文引用了素材之外的编号标记，也视为潜在多变量。
  const strayRefs = body.match(/\[(\d+)\]/g) ?? [];
  if (strayRefs.some((ref) => Number(ref.slice(1, -1)) > ideaIds.length)) extraSignals += 1;
  return extraSignals > 0;
}

export type DimensionResult = {
  dimension: 'writing' | 'reading' | 'author' | 'reach';
  source: 'ai' | 'author' | 'platform' | 'system';
  summary: string;
  evidence: string[];
  opinionFlag: boolean;
};

/** 确定性证据物件，供 AI 评价引用；不编造指标。 */
export function evaluateDeterministic(input: {
  chapter: ChapterSource;
  variantBody: string;
  rules: EditorialRule[];
}): { writing: DimensionResult; reading: DimensionResult } {
  const a = checkChapter(
    { claim: input.chapter.claim, body: input.chapter.body },
    input.rules,
  );
  const b = checkChapter(
    { claim: input.chapter.claim, body: input.variantBody },
    input.rules,
  );
  const changedGates = a.items
    .filter((item) => {
      const after = b.items.find((x) => x.key === item.key)?.level;
      return after !== undefined && after !== item.level;
    })
    .map((item) => {
      const after = b.items.find((x) => x.key === item.key)!.level;
      return `${item.key}: ${item.level}→${after}`;
    });
  const writingEvidence = changedGates.length > 0 ? changedGates : ['两版门禁结果一致'];
  return {
    writing: {
      dimension: 'writing',
      // P6.1：这是程序测量，不是作者评价。
      source: 'system',
      summary:
        changedGates.length > 0
          ? `两版在 ${changedGates.length} 项确定性检测上不同：${changedGates.join('；')}`
          : '两版在确定性检测上没有差异',
      evidence: writingEvidence,
      opinionFlag: false,
    },
    reading: {
      dimension: 'reading',
      source: 'system',
      summary: `原版 ${input.chapter.body.length} 字 / 实验版 ${input.variantBody.length} 字；小标题 ${(input.chapter.body.match(/^##\s/gm) ?? []).length} → ${(input.variantBody.match(/^##\s/gm) ?? []).length}`,
      evidence: ['字数', '小标题数'],
      opinionFlag: false,
    },
  };
}

/** AI 差异分析：必须标 model-opinion + 不确定性话术；数字先过白名单闸门，调用计入 owner 配额。 */
export async function analyzeDifference(input: {
  ownerId: string;
  projectId: string;
  config: LLMConfig | null;
  design: ExperimentDesign;
  original: string;
  variant: string;
  knownMetrics: WorkMetricRow[];
  fetchImpl?: typeof fetch | undefined;
  signal?: AbortSignal | undefined;
}): Promise<DimensionResult | null> {
  if (!isConfigured(input.config)) return null;
  const messages: ChatMessage[] = [
    {
      role: 'system',
      content:
        '你是批判编辑，负责对照两版差异并给出简短意见。禁止给出总分或百分比；禁止使用原文和补录数据里没有的数字；禁止写"实验证明"。输出不超过 200 字。',
    },
    {
      role: 'user',
      content: `实验关闭的规则：${input.design.ruleName}\n原版：\n${input.original}\n\n实验版：\n${input.variant}`,
    },
  ];
  const invoked = await invokeModel({
    ownerId: input.ownerId,
    projectId: input.projectId,
    purpose: 'ablation-analysis',
    config: input.config!,
    messages,
    params: { ruleId: input.design.ruleId },
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (invoked.kind !== 'success') return null;
  if (containsFabricatedNumber(invoked.text, input.knownMetrics)) {
    await invoked.markBusinessInvalid('AI 差异分析引用了未补录数字');
    return null;
  }
  const summary = `${invoked.text.trim()}\n（这只是模型评价，不能证明真实读者更喜欢这种写法。）`;
  return {
    dimension: 'reading',
    source: 'ai',
    summary,
    evidence: [input.design.ruleId],
    opinionFlag: true,
  };
}

export const UNCERTAINTY_NOTE = '这只是模型评价，不能证明真实读者更喜欢这种写法。';
