/**
 * P13.3 AI 轻量整理引擎（确定性版）：不调模型也能给出可追溯的整理建议。
 * 严格三态分离：原文照录 / 对原文的机械归纳 / 未确认推断（一律标 unconfirmed）。
 * 绝不把推断写成作者观点；保存记录不依赖本函数成功。
 */

export type SuggestionKind = 'summary' | 'type' | 'keyword' | 'open_question' | 'potential';

export type CoachSuggestion = {
  kind: SuggestionKind;
  /** direct=原文直接表达；derived=对原文的机械归纳；unconfirmed=AI 推断未确认 */
  basis: 'direct' | 'derived' | 'unconfirmed';
  text: string;
  sourceExcerpt: string;
};

export type CoachProposal = {
  summary: string;
  suggestedType: string;
  keywords: string[];
  suggestions: CoachSuggestion[];
};

/** 从原文机械提取首句作为摘要——只做截断与去空白，不改写语义。 */
function firstSentence(text: string, max = 120): string {
  const clean = text.trim().replace(/\s+/g, ' ');
  const match = clean.split(/[。！？.!?\n]/)[0];
  const sentence = (match || clean).trim();
  return sentence.length > max ? `${sentence.slice(0, max)}…` : sentence;
}

/** 机械关键词：按常见分隔切词，取出现≥2或长度≥4的片段，最多 5 个；不发明新词。 */
function keywordsOf(text: string): string[] {
  const tokens = text
    .split(/[\s,，。、;；:：!！?？（）()\[\]]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && /[\u4e00-\u9fa5a-zA-Z0-9]/.test(t));
  const freq = new Map<string, number>();
  for (const t of tokens) freq.set(t, (freq.get(t) ?? 0) + 1);
  return [...freq.entries()]
    .filter(([t, n]) => n >= 2 || t.length >= 4)
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, 5)
    .map(([t]) => t);
}

/** 按原文里的显式信号推断类型；无信号返回空（未分类不强行分类）。 */
function typeFromText(text: string): string {
  const rules: [RegExp, string][] = [
    [/为什么|如何|怎么|是否|怎么办|问题/, 'question'],
    [/今天|经历|发生|遇到|做了/, 'experience'],
    [/观察|发现|注意到|看到/, 'observation'],
    [/读|书|文章|课程|学到|笔记/, 'learning'],
    [/写|改稿|章节|草稿|正文|卡住/, 'writing_progress'],
    [/认为|观点|觉得|应该|主张/, 'idea'],
  ];
  for (const [re, type] of rules) if (re.test(text)) return type;
  return '';
}

/** 生成整理提案；summary 是机械归纳，suggestions 里推断项一律 unconfirmed。 */
export function proposeCoach(rawInput: string, existingType = ''): CoachProposal {
  const excerpt = rawInput.trim().slice(0, 160);
  const summary = firstSentence(rawInput);
  const keywords = keywordsOf(rawInput);
  const inferredType = existingType || typeFromText(rawInput);
  const suggestions: CoachSuggestion[] = [
    {
      kind: 'summary', basis: 'derived', text: summary, sourceExcerpt: excerpt,
    },
  ];
  if (inferredType) {
    suggestions.push({
      kind: 'type', basis: 'unconfirmed', text: inferredType, sourceExcerpt: excerpt,
    });
  }
  for (const kw of keywords) {
    suggestions.push({
      kind: 'keyword', basis: 'derived', text: kw, sourceExcerpt: excerpt,
    });
  }
  if (/为什么|如何|怎么|是否|问题/.test(rawInput)) {
    suggestions.push({
      kind: 'open_question', basis: 'unconfirmed',
      text: firstSentence(rawInput), sourceExcerpt: excerpt,
    });
  }
  return {
    summary,
    suggestedType: inferredType,
    keywords,
    suggestions,
  };
}

/** 提案闸门：不接受总分、不接受把 unconfirmed 当成作者确认字段。 */
export function validateProposal(raw: unknown): { ok: true; proposal: CoachProposal } | { ok: false; reason: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: '提案不是对象' };
  const value = raw as Record<string, unknown>;
  if (typeof value.summary !== 'string' || !value.summary.trim()) return { ok: false, reason: '缺少摘要' };
  if ('score' in value || 'totalScore' in value) return { ok: false, reason: '整理不给总分' };
  if (!Array.isArray(value.suggestions)) return { ok: false, reason: '缺少建议列表' };
  const allowedBasis = new Set(['direct', 'derived', 'unconfirmed']);
  for (const s of value.suggestions as Record<string, unknown>[]) {
    if (!s || typeof s !== 'object') return { ok: false, reason: '建议格式不合法' };
    if (!allowedBasis.has(String(s.basis))) return { ok: false, reason: '建议来源分类不合法' };
    if (typeof s.sourceExcerpt !== 'string') return { ok: false, reason: '建议缺少来源摘录' };
  }
  return { ok: true, proposal: value as unknown as CoachProposal };
}
