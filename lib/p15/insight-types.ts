/**
 * P15 洞察类型与禁用措辞（纯函数，无 IO）。
 *
 * 纪律（需求 §23.1 / §24.4 / §27）：
 * - AI 只能提假设，不替作者定义思想、人格、动机或人生状态；
 * - 每条洞察至少有来源，无来源必须标 isHypothesis；
 * - confidence 是质量等级，不是统计概率；
 * - 不凭记录减少推断缺动力/情绪变化，不给总分。
 */

export const INSIGHT_TYPES = ['focus', 'new_idea', 'relation', 'conflict', 'open_question', 'opportunity'] as const;
export type InsightType = (typeof INSIGHT_TYPES)[number];

export const INSIGHT_TYPE_LABEL: Record<InsightType, string> = {
  focus: '本期关注',
  new_idea: '新观点',
  relation: '思想关联',
  conflict: '冲突与变化',
  open_question: '待探索问题',
  opportunity: '创作机会',
};

export const AUTHOR_STATUSES = ['unseen', 'accepted', 'partial', 'corrected', 'rejected'] as const;
export type AuthorStatus = (typeof AUTHOR_STATUSES)[number];

export type InsightDraft = {
  insightType: InsightType;
  title: string;
  summary: string;
  interpretation: string;
  evidenceRefs: Array<{ type: 'daily_entry' | 'idea_card' | 'topic' | 'writing_output' | 'knowledge_source'; id: string; excerpt?: string | undefined }>;
  evidenceExcerpts: string[];
  confidence: 'low' | 'medium' | 'high';
  isHypothesis: boolean;
  dedupeKey: string;
};

/** 定性/人格/心理/总分类措辞：命中即质量门禁不过，不采纳该洞察。 */
const FORBIDDEN_PATTERNS: RegExp[] = [
  /人格|性格内向|性格外向/,
  /心理(健康|疾病|问题|状态)|抑郁|焦虑症|躁郁/,
  /智力|智商|天赋|能力(不足|很差|出众)/,
  /你(已经|正在)变成|你(是|不是)一个.{0,8}(人|型)/,
  /更成熟|成长更好|进步巨大|退步了/,
  /缺乏(动力|自律|毅力)|懒(惰|散)|没有坚持/,
  /综合(评分|得分)|\d{2,3}\s*分(?![钟秒])|评分\s*\d|百分之[零一二三四五六七八九十百\d]+/,
  /建议你(必须|应该)改变(人生|职业|价值观)/,
];

/** 返回文本中命中的第一个禁用定性措辞，未命中返回 null。 */
export function forbiddenPhraseIn(text: string): string | null {
  for (const re of FORBIDDEN_PATTERNS) {
    const match = re.exec(text);
    if (match) return match[0];
  }
  return null;
}

/** 无来源推断必须标假设；有来源但措辞命中禁用词也不得作为事实呈现。 */
export function insightIsSafe(draft: InsightDraft): { ok: boolean; reason: string } {
  if (!INSIGHT_TYPES.includes(draft.insightType)) return { ok: false, reason: '未知洞察类型' };
  if (draft.title.trim().length < 2) return { ok: false, reason: '标题过短' };
  const hasSource = draft.evidenceRefs.length > 0;
  if (!hasSource && !draft.isHypothesis) return { ok: false, reason: '无来源推断必须标为假设' };
  const allText = `${draft.title}\n${draft.summary}\n${draft.interpretation}`;
  const phrase = forbiddenPhraseIn(allText);
  if (phrase) return { ok: false, reason: `包含不允许的定性措辞：${phrase}` };
  return { ok: true, reason: '' };
}

/** 长期主题至少需要两个不同日期的来源，避免把一次偶然提及说成长期关注（§24.2A）。 */
export function enoughForLongTerm(dates: string[]): boolean {
  const unique = new Set(dates.map((d) => String(d).slice(0, 10)));
  return unique.size >= 2;
}
