/**
 * P9.3 纯函数 BM25（Okapi BM25，k1=1.5, b=0.75）。
 *
 * 不连数据库、不调模型、不绑定供应商：输入是已经分好词的 token 数组，
 * 输出按分数降序的候选，便于在检索层做可重复的混合排序与单测。
 */

export const BM25_K1 = 1.5;
export const BM25_B = 0.75;

/** 一篇待打分文档；chunkId 必须能指回具体知识块。 */
export type BM25Document = {
  chunkId: string;
  tokens: readonly string[];
};

/** 排序后的候选；matchedTokens 只保留查询里确实在文档中出现的词。 */
export type BM25Candidate = {
  chunkId: string;
  score: number;
  matchedTokens: string[];
};

/**
 * 对已分词查询与文档集合做 BM25 打分。
 *
 * 纯函数：相同输入必得相同输出；query/doc tokens 均不去重语义，查询词重复只算一次，
 * 文档词频按出现次数计。并列时按 chunkId 字典序，保证回归可比对。
 *
 * @param queryTokens 已分词查询 token（建议复用 queryTokens 的中文 2-gram + 英文词规则）
 * @param documents 已分词的文档集合
 * @returns 仅含正分的候选，按 score 降序；无查询词/无文档时返回空数组
 */
export function bm25Rank(
  queryTokens: readonly string[],
  documents: readonly BM25Document[],
): BM25Candidate[] {
  const query = [...new Set(queryTokens.map((t) => t.trim().toLowerCase()).filter(Boolean))];
  if (query.length === 0 || documents.length === 0) return [];

  const documentTokens = documents.map((doc) => doc.tokens.map((t) => t.toLowerCase()));
  const documentLengths = documentTokens.map((tokens) => tokens.length);
  const avgLength = documentLengths.reduce((sum, n) => sum + n, 0) / documents.length || 1;
  const total = documents.length;

  const candidates: BM25Candidate[] = [];
  for (let docIndex = 0; docIndex < documents.length; docIndex += 1) {
    const counts = new Map<string, number>();
    for (const token of documentTokens[docIndex] ?? []) {
      counts.set(token, (counts.get(token) ?? 0) + 1);
    }
    const length = documentLengths[docIndex] ?? 0;
    const matchedTokens: string[] = [];
    let score = 0;

    for (const token of query) {
      const tf = counts.get(token) ?? 0;
      if (tf === 0) continue;
      let df = 0;
      for (const tokens of documentTokens) {
        if (tokens.includes(token)) df += 1;
      }
      const idf = Math.log(1 + (total - df + 0.5) / (df + 0.5));
      const denominator = tf + BM25_K1 * (1 - BM25_B + (BM25_B * length) / avgLength);
      score += idf * ((tf * (BM25_K1 + 1)) / denominator);
      matchedTokens.push(token);
    }

    if (score > 0) {
      candidates.push({ chunkId: documents[docIndex]!.chunkId, score, matchedTokens });
    }
  }

  return candidates.sort((a, b) => b.score - a.score || a.chunkId.localeCompare(b.chunkId));
}
