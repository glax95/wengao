import { createHash } from 'node:crypto';
import type { DiscoverySource } from './sources';

const STOP = new Set([
  '我们', '你们', '他们', '这个', '那个', '一个', '不是', '就是', '还有', '自己', '可以', '因为', '所以',
  '但是', '如果', '这些', '那些', '以及', '对于', '关于', '没有', '觉得', '认为', '可能', '已经', '还是',
  '这样', '那样', '什么', '怎么', '问题', '时候', '一下', '现在', '之后', '之前', '这个', '一个',
]);

/** 中文 2-gram + ASCII 词，足以发现共现主题，不假装做语义理解。 */
export function tokenize(text: string): string[] {
  const tokens = new Set<string>();
  const han = text.match(/[\u4e00-\u9fa5]+/g) ?? [];
  for (const run of han) {
    for (let i = 0; i + 2 <= run.length; i += 1) {
      const w = run.slice(i, i + 2);
      if (!STOP.has(w)) tokens.add(w);
    }
  }
  for (const m of text.matchAll(/[a-zA-Z][a-zA-Z0-9_-]{1,20}/g)) tokens.add(m[0].toLowerCase());
  return [...tokens];
}

/** 把来源文本压成固定长度摘要，用于候选卡片与证据摘录。 */
export function excerptOf(text: string, max = 90): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/** 主题聚类：只保留至少两条来源共现的词，避免单条模糊笔记被包装成高质量选题。 */
export function clusterThemes(sources: DiscoverySource[]): Array<{ keyword: string; hits: DiscoverySource[] }> {
  const docFreq = new Map<string, Set<number>>();
  sources.forEach((s, i) => {
    for (const t of tokenize(`${s.title} ${s.text}`)) {
      const set = docFreq.get(t) ?? new Set<number>();
      set.add(i);
      docFreq.set(t, set);
    }
  });
  const ranked = [...docFreq.entries()]
    .filter(([, docs]) => docs.size >= 2)
    .sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))
    .slice(0, 6);
  return ranked.map(([keyword, docs]) => ({
    keyword,
    hits: [...docs].map((i) => sources[i]).filter((s): s is DiscoverySource => Boolean(s)),
  }));
}

/** 由多个结构化片段生成稳定去重键；顺序敏感，调用方需自行排序。 */
export function stableKey(parts: string[]): string {
  return createHash('sha256').update(parts.join('\u0000'), 'utf8').digest('hex').slice(0, 24);
}

/**
 * P16: 主题身份键——只由核心问题/语义骨架生成，不含证据 id。
 * 与新证据集合无关，跨扫描稳定，用于「同一选题的新证据/新角度」匹配。
 */
export function themeKeyOf(coreQuestion: string, angle = ''): string {
  const normalize = (s: string) => s.replace(/[\s，。、：:？?「」『』！!；;,.]/g, '').trim().toLowerCase();
  return stableKey([normalize(coreQuestion) || coreQuestion.trim(), normalize(angle)]);
}

/** P16: 核心问题语义骨架的归一文本，供相似主题判定（标题不同但问题相同）。 */
export function normalizeQuestion(coreQuestion: string): string {
  return coreQuestion.replace(/[\s，。、：:？?「」『』！!；;,.]/g, '').trim().toLowerCase();
}
