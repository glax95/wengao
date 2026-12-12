/**
 * P11.4b AI 补充建议通道（纯函数 + 可注入调用器）。
 *
 * 纪律：
 * ① 规则初筛永远是第一道（generationSource='rule'）；AI 只补充规则漏掉的句子，
 *    结果一律 generationSource='ai'、status 由仓储层写成 pending，作者逐条确认才成资产。
 * ② AI 给出的 quote 必须在正文里逐字存在，否则丢弃——不许让模型凭空造作者观点。
 * ③ 本模块不读库、不写库、不确认：测试注入假调用器即可，不调真实外部模型。
 */

import {
  EXTRACT_OBJECT_TYPES,
  contentDedupeKey,
  isDuplicateText,
  locateQuote,
  type ExtractionCandidate,
  type ExtractObjectType,
} from '@/lib/knowledge/extract';

export const AI_SUGGESTION_PREFIX = '【AI 建议】';

/** AI 建议必须经作者确认；本模块任何路径都不能自动确认。 */
export const AI_SUGGESTIONS_REQUIRE_CONFIRMATION = true as const;

export type AiSuggestion = {
  /** 必须是正文逐字片段 */
  quote: string;
  objectType?: string;
  category?: string;
  /** 为什么建议沉淀；只作展示，不落成作者观点 */
  rationale?: string;
};

export type AiSuggestionRequest = {
  title: string;
  body: string;
  /** 规则初筛已命中的原句，避免重复建议 */
  knownQuotes: string[];
};

export type AiSuggestionCaller = (request: AiSuggestionRequest) => Promise<AiSuggestion[]>;

export type AiSuggestionOutcome = {
  candidates: ExtractionCandidate[];
  /** 通过校验的建议数 */
  accepted: number;
  /** 被丢弃的建议数（正文里找不到 / 类别非法 / 重复） */
  rejected: number;
  /** 调用器失败时的人话原因；成功为空字符串 */
  failure: string;
};

/** 把 AI 建议内容显式标注，展示与注入时不许冒充作者原话。 */
export function markAiSuggestionContent(quote: string): string {
  return `${AI_SUGGESTION_PREFIX}${quote}`;
}

const LABELS: Record<ExtractObjectType, string> = {
  claim: '观点',
  experience: '经历',
  evidence: '依据',
  counter: '反例',
  fact: '待验证事实',
  preference: '表达偏好',
};

function isObjectType(value: string | undefined): value is ExtractObjectType {
  return Boolean(value) && (EXTRACT_OBJECT_TYPES as readonly string[]).includes(value as string);
}

/**
 * 调用注入的 AI 补建议通道并做全量校验。
 * 任何一条建议定位失败都只丢它自己，不污染其他候选；整体失败返回空候选 + failure。
 */
export async function suggestWithAi(input: {
  title: string;
  body: string;
  /** 规则候选与已有资产正文，一起用于查重 */
  known?: string[];
  call: AiSuggestionCaller;
  limit?: number;
}): Promise<AiSuggestionOutcome> {
  const limit = Math.max(1, Math.min(20, input.limit ?? 8));
  const knownQuotes = (input.known ?? []).map((q) => q.trim()).filter(Boolean);
  let suggestions: AiSuggestion[];
  try {
    suggestions = await input.call({ title: input.title, body: input.body, knownQuotes });
  } catch (error) {
    return {
      candidates: [],
      accepted: 0,
      rejected: 0,
      failure: error instanceof Error ? error.message : 'AI 建议通道调用失败',
    };
  }
  if (!Array.isArray(suggestions)) {
    return { candidates: [], accepted: 0, rejected: 0, failure: 'AI 建议通道返回格式不合法' };
  }

  const candidates: ExtractionCandidate[] = [];
  const seen: string[] = [...knownQuotes];
  let rejected = 0;
  let cursor = 0;
  for (const suggestion of suggestions) {
    if (candidates.length >= limit) break;
    const quote = typeof suggestion?.quote === 'string' ? suggestion.quote.trim() : '';
    if (!quote) { rejected += 1; continue; }
    if (!isObjectType(suggestion.objectType)) { rejected += 1; continue; }
    // 顺序游标：同一句重复出现时也各自定位，绝不把 offset 指错。
    const located = locateQuote(input.body, quote, cursor);
    if (!located) { rejected += 1; continue; }
    if (isDuplicateText(quote, seen)) { rejected += 1; continue; }
    cursor = located.offset + located.length;
    const objectType = suggestion.objectType;
    candidates.push({
      objectType,
      category: (suggestion.category ?? LABELS[objectType]).slice(0, 40),
      quote,
      offset: located.offset,
      length: located.length,
      content: markAiSuggestionContent(quote),
      dedupeKey: contentDedupeKey(quote),
      generationSource: 'ai',
      aiSuggestion: true,
    });
    seen.push(quote);
  }
  return { candidates, accepted: candidates.length, rejected, failure: '' };
}
