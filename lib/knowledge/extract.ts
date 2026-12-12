/**
 * P10.2 文章完成后知识反向沉淀：确定性候选抽取（纯函数）。
 *
 * 纪律：候选 quote 必须是正文逐字片段，保留 offset/length；不摘要、不改写作者原话；
 * 候选不是资产，作者确认后才落 idea_cards；与已有资产按规范化文本查重。
 *
 * P11.4b 修订：
 * ① offset/length 用正则命中位置直接算，不再 `body.indexOf(quote)`——同一句在正文出现两次时
 *    indexOf 永远指回第一次，候选会指向错误的原文位置。
 * ② dedupe 改 SHA-256（原来 32 位 FNV 碰撞率高，不同句子会被当成同一句跳过）。
 * 这里自带纯 JS 实现，避免纯函数模块被客户端组件引用时拖入 node:crypto。
 */

export type ExtractObjectType = 'claim' | 'experience' | 'evidence' | 'counter' | 'fact' | 'preference';

/** rule=规则初筛；ai=AI 补充建议（一律 pending，作者逐条确认才成资产）。 */
export type GenerationSource = 'rule' | 'ai';

export type ExtractionCandidate = {
  objectType: ExtractObjectType;
  category: string;
  quote: string;
  offset: number;
  length: number;
  content: string;
  dedupeKey: string;
  /** 缺省视为 rule，便于旧数据与旧调用方兼容 */
  generationSource?: GenerationSource;
  /** 内容是否为 AI 建议（展示与注入必须标「AI 建议」，不得冒充作者观点） */
  aiSuggestion?: boolean;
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

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const rotr = (x: number, n: number): number => ((x >>> n) | (x << (32 - n))) >>> 0;

/** 纯 JS SHA-256，返回 64 位小写十六进制；与 node:crypto 结果一致（回归里已对比）。 */
export function sha256Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const bitLen = bytes.length * 8;
  const totalLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(totalLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(totalLen - 8, Math.floor(bitLen / 4294967296));
  view.setUint32(totalLen - 4, bitLen >>> 0);

  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Uint32Array(64);
  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let t = 0; t < 16; t += 1) w[t] = view.getUint32(offset + t * 4);
    for (let t = 16; t < 64; t += 1) {
      const x = w[t - 15] ?? 0;
      const y = w[t - 2] ?? 0;
      const s0 = rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3);
      const s1 = rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10);
      w[t] = ((w[t - 16] ?? 0) + s0 + (w[t - 7] ?? 0) + s1) >>> 0;
    }
    let a = h[0]!, b = h[1]!, c = h[2]!, d = h[3]!, e = h[4]!, f = h[5]!, g = h[6]!, hh = h[7]!;
    for (let t = 0; t < 64; t += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + (SHA256_K[t] ?? 0) + (w[t] ?? 0)) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]! + a) >>> 0; h[1] = (h[1]! + b) >>> 0;
    h[2] = (h[2]! + c) >>> 0; h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0; h[5] = (h[5]! + f) >>> 0;
    h[6] = (h[6]! + g) >>> 0; h[7] = (h[7]! + hh) >>> 0;
  }
  return h.map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('');
}

/** 内容级查重键：同一句无论出现在哪一章都是同一个键，避免重复沉淀。 */
export function contentDedupeKey(text: string): string {
  return `sha256:${sha256Hex(normalizeForDedupe(text))}`;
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
  // matchAll 自带命中下标：offset 由正则位置直接算，保证 quote === body.slice(offset, offset+length)。
  for (const match of input.body.matchAll(sentence)) {
    const raw = match[0];
    const matchIndex = match.index ?? 0;
    const leading = raw.length - raw.trimStart().length;
    const quote = raw.trim();
    if (quote.length < 8) continue;
    const offset = matchIndex + leading;
    if (input.body.slice(offset, offset + quote.length) !== quote) continue;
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
      dedupeKey: contentDedupeKey(quote),
      generationSource: 'rule',
      aiSuggestion: false,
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

/** 在正文里按真实位置定位一段引用；找不到或对不上返回 null，绝不外推 offset。 */
export function locateQuote(
  body: string,
  quote: string,
  from = 0,
): { offset: number; length: number } | null {
  const needle = quote.trim();
  if (needle.length === 0) return null;
  // 顺序扫描游标：从上次命中之后继续找，同一句重复出现时也能各自定位。
  let cursor = Math.max(0, from);
  while (cursor <= body.length) {
    const at = body.indexOf(needle, cursor);
    if (at < 0) return null;
    if (body.slice(at, at + needle.length) === needle) return { offset: at, length: needle.length };
    cursor = at + 1;
  }
  return null;
}
