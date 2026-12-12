/**
 * P10.2 文章完成后知识反向沉淀：确定性候选抽取（纯函数）。
 *
 * 纪律：候选 quote 必须是正文逐字片段，保留 offset/length；不摘要、不改写作者原话；
 * 候选不是资产，作者确认后才落 idea_cards；与已有资产按规范化文本查重。
 */

export type ExtractObjectType = 'claim' | 'experience' | 'evidence' | 'counter' | 'fact' | 'preference';

export type ExtractionCandidate = {
  objectType: ExtractObjectType;
  category: string;
  quote: string;
  offset: number;
  length: number;
  content: string;
  dedupeKey: string;
};

const PATTERNS: Array<{ objectType: ExtractObjectType; category: string; re: RegExp }> = [
  { objectType: 'claim', category: '观点', re: /我认为|我的判断|我主张|在我看来|我一直觉得|我的结论是/ },
  { objectType: 'experience', category: '经历', re: /有一次|我当时|那一年|我经历过|我做过|亲手写过/ },
  { objectType: 'evidence', category: '依据', re: /数据显示|统计显示|根据.*?数据|调研显示|来源|这个数字/ },
  { objectType: 'counter', category: '反例', re: /但是|然而|反例|例外|另一种情况|反过来/ },
  { objectType: 'fact', category: '待验证事实', re: /据说|大家都说|普遍认为|一般来说|应该.*?吧|可能/ },
  { objectType: 'preference', category: '表达偏好', re: /我喜欢|我习惯|我不喜欢|我倾向|我更愿意/ },
];

/** 规范化只用于查重，不用于展示或落库正文。 */
export function normalizeForDedupe(text: string): string {
  return text.replace(/[\s，。；：、？！,.!?;:"'“”‘’（）()]/g, '').toLowerCase();
}

function hash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function bigrams(text: string): Set<string> {
  const grams = new Set<string>();
  for (let i = 0; i + 1 < text.length; i += 1) grams.add(text.slice(i, i + 2));
  return grams;
}

/** 同一句或高度重合（Jaccard ≥ 0.8）视为重复，避免反复沉淀同一资产。 */
export function isDuplicateText(text: string, existing: string[]): boolean {
  const a = normalizeForDedupe(text);
  if (a.length < 4) return false;
  const aGrams = bigrams(a);
  return existing.some((item) => {
    const b = normalizeForDedupe(item);
    if (a === b) return true;
    if (b.length < 4) return false;
    const bGrams = bigrams(b);
    let shared = 0;
    for (const g of aGrams) if (bGrams.has(g)) shared += 1;
    const union = new Set([...aGrams, ...bGrams]).size;
    return union > 0 && shared / union >= 0.8;
  });
}

export type ExtractInput = {
  chapterId: string;
  title: string;
  body: string;
  /** 已有思想卡/已确认资产正文，用于查重 */
  existingContents: string[];
  limit?: number;
};

/** 按句抽取候选，返回原文逐字片段与稳定 dedupeKey；无匹配返回空数组。 */
export function extractCandidates(input: ExtractInput): ExtractionCandidate[] {
  const out: ExtractionCandidate[] = [];
  const seen: string[] = [...input.existingContents];
  const limit = Math.max(1, Math.min(20, input.limit ?? 10));
  const sentence = /[^。！？；\n]+[。！？；]?/g;
  for (const match of input.body.matchAll(sentence)) {
    const quote = match[0].trim();
    if (quote.length < 8) continue;
    const offset = input.body.indexOf(quote);
    if (offset < 0) continue;
    if (isDuplicateText(quote, seen)) continue;
    const hit = PATTERNS.find((p) => p.re.test(quote));
    if (!hit) continue;
    const candidate: ExtractionCandidate = {
      objectType: hit.objectType,
      category: hit.category,
      quote,
      offset,
      length: quote.length,
      // 内容逐字等于原句：不摘要、不改写。
      content: quote,
      dedupeKey: `${input.chapterId}:${hash(normalizeForDedupe(quote))}`,
    };
    out.push(candidate);
    seen.push(quote);
    if (out.length >= limit) break;
  }
  return out;
}

export const EXTRACT_OBJECT_TYPES: readonly ExtractObjectType[] = [
  'claim', 'experience', 'evidence', 'counter', 'fact', 'preference',
];
