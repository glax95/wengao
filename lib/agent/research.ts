/**
 * 研究员检索层（P2/P9.3）：确定性检索 + 可评估混合排序，不调用外部模型。
 *
 * 为什么不用模型：文档二要求「知识库为空就如实说、不伪造引用」，且规格 P2 验收
 * 「检索结果可溯源、来源标签不混、无知识库时不伪造」。确定性检索能逐条指回出处，
 * 模型没接入时也能工作，且命中逻辑可回归、不随模型漂移。
 *
 * 来源纪律：
 * - 个人知识库导入（paste/file）→ source=knowledge；外部连接登记（api）→ source=external。
 * - 每条命中带 sourceRef（知识源 id）与 supports（本轮要支撑的论点，取自作者查询原文）。
 * - 反证只从内容里显式标注的句子提取，没有就留空并如实说明，绝不编造。
 *
 * P9.3：knowledge_chunks 为空时逐条退回原关键词检索（结果一致）；有分块时叠加
 * 纯 TS BM25 排序。embedding 只在显式注入 provider 时启用，不绑定任何供应商。
 */

import 'server-only';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { listKnowledgeSources, listIdeaCards, ownsProject } from '@/lib/repo/conversation';
import type { SourceKind } from '@/lib/agent/types';
import { wrapUntrustedData } from '@/lib/agent/untrusted';
import { db } from '@/lib/db/client';
import { knowledgeChunks, knowledgeSources } from '@/lib/db/schema';
import { bm25Rank } from './bm25';

export type ResearchHit = {
  /** 只允许 knowledge / external：检索命中的是资料，不是作者原话或 AI 生成 */
  source: Extract<SourceKind, 'knowledge' | 'external'>;
  /** 知识源 id，可指回出处 */
  sourceRef: string;
  sourceName: string;
  tag: string;
  content: string;
  /** 资料回显用的不可信边界块；content 原文保持不变，供落库与去重使用 */
  wrappedContent?: string | undefined;
  /** 本轮要支撑的论点，取自作者查询原文，不编造 */
  supports: string;
  /** 内容里显式标注的反证句；没有则空 */
  counter: string;
  score: number;
  /** P9.3：keyword 为原关键词命中，bm25 为分块命中，semantic 为显式 provider 命中 */
  matchKind?: 'keyword' | 'bm25' | 'semantic' | 'none';
  /** P9.3：命中依据（命中词/相似度），供评估与人工复核 */
  relevanceBasis?: string;
  /** P9.3：证据角色；低区分度命中不冒充有效论据 */
  evidenceRole?: 'support' | 'counter' | 'background' | 'irrelevant';
  /** P9.3：资料本身的发布时间（不是落库时间） */
  sourceTime?: string | null;
  /** P9.3：知识源同步状态；api 源无真实抓取时只能是 registered */
  syncStatus?: SourceSyncStatus;
  syncError?: string;
};

export type ResearchResult = {
  hits: ResearchHit[];
  /** 知识源数量（含未启用不计），供「知识库为空」判断 */
  sourceCount: number;
  /** 是否因无知识源/无命中而降级（诚实说明，不是失败） */
  empty: boolean;
};

export type SourceSyncStatus = 'registered' | 'synced' | 'failed' | 'needs_auth';

/** 可替换的向量接口：默认不启用，provider 由调用方注入，不引入供应商耦合。 */
export interface EmbeddingProvider {
  embed(text: string): Promise<readonly number[]> | readonly number[];
}

/** 低于该分且只命中高频繁词的结果，不冒充有效论据。 */
export const RELEVANCE_SCORE_THRESHOLD = 1;

type SearchSource = {
  id: string;
  ownerId?: string;
  projectId?: string | null;
  name: string;
  kind: string;
  content: string;
  enabled?: boolean;
  sourceTime?: string | Date | null;
  syncStatus?: SourceSyncStatus | string;
  syncError?: string;
  lastSyncedAt?: string | Date | null;
};

type SearchCard = {
  id: string;
  source?: string | null;
  sourceRef?: string | null;
  content: string;
  tag: string;
  counter: string;
  ownerId?: string;
  projectId?: string;
};

type SearchChunk = {
  id: string;
  sourceId: string;
  ownerId?: string;
  projectId?: string | null;
  chunkIndex: number;
  content: string;
  sourceTime?: string | Date | null;
  tokens?: readonly string[];
};

/**
 * 注入式检索数据：测试用固定资料跑评测，不依赖知识源落库内容；
 * ownsProject 显式给出时可跳过归属查询，但 sources/chunks 仍按 ownerId/projectId 过滤。
 */
export type SearchInjection = {
  ownsProject?: boolean;
  sources?: SearchSource[];
  cards?: SearchCard[];
  chunks?: SearchChunk[];
  sourceStatuses?: Record<string, { syncStatus?: string; syncError?: string; lastSyncedAt?: string | Date | null; sourceTime?: string | Date | null }>;
};

export type SearchOptions = {
  limit?: number;
  /** false 时完全退回关键词检索，供评测基线对比 */
  enableBm25?: boolean;
  embeddingProvider?: EmbeddingProvider;
  injected?: SearchInjection;
};

type SourceStatus = {
  syncStatus: SourceSyncStatus;
  syncError: string;
  lastSyncedAt: string | null;
  sourceTime: string | null;
};

type InternalHit = ResearchHit & {
  matchedTokens: string[];
  semanticSimilarity?: number;
};

const SYNC_STATUSES = new Set<SourceSyncStatus>(['registered', 'synced', 'failed', 'needs_auth']);

/** 中文按 2-gram、英文数字按词提取查询 token；停用词剔除。 */
export function queryTokens(text: string): string[] {
  const stop = new Set(['的', '了', '和', '与', '把', '帮', '找', '查', '一下', '资料', '素材', '有没有', '知识库', '相关']);
  const raw = text.toLowerCase().match(/[\u4e00-\u9fa5]{2,}|[a-z0-9]{2,}/g) ?? [];
  const tokens = new Set<string>();
  for (const chunk of raw) {
    if (/^[a-z0-9]+$/.test(chunk)) {
      if (!stop.has(chunk)) tokens.add(chunk);
      continue;
    }
    if (stop.has(chunk)) continue;
    // 长中文串切成 2-gram，短串整段保留
    if (chunk.length <= 2) tokens.add(chunk);
    else for (let i = 0; i < chunk.length - 1; i += 1) tokens.add(chunk.slice(i, i + 2));
  }
  return [...tokens];
}

/** 切段：按空行/换行/句号分，保留有意义长度的片段。 */
export function splitPassages(content: string): string[] {
  const parts = content
    .split(/\n\s*\n|\n|[。！？!?]/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 8);
  // 「反证：」等显式标注的段落是上一条素材的反面，必须跟着主段走，否则检索命中
  // 主段时反证会丢失。只认显式标注，不认「但是/然而」这类自然语言转折——那是
  // 行文语气，不是作者标注的反证，误判等于替作者下结论。
  const merged: string[] = [];
  for (const part of parts) {
    if (/^(反证|反例|不适用)\s*[:：]/.test(part) && merged.length > 0) {
      merged[merged.length - 1] = `${merged[merged.length - 1]}。${part}`;
    } else {
      merged.push(part);
    }
  }
  return merged;
}

/** 从段落里抽显式标注的反证；没标注就没有，不编造。 */
function extractCounter(passage: string): string {
  // 只认作者显式标注的反证，取全部标注句（一段里可能有多条），不靠转折词猜。
  const marks = [...passage.matchAll(/(?:反证|反例|不适用)\s*[:：]\s*([^\n。；;]{6,120})/g)];
  return marks.map((m) => m[1]?.trim()).filter(Boolean).join('；');
}

function sourceKindFor(kind: string): ResearchHit['source'] {
  // api = 外部知识库连接登记；paste/file = 本地导入的个人知识库内容
  return kind === 'api' ? 'external' : 'knowledge';
}

/** 命中摘要的不可信包装：来源四项齐全才包装，原始 content 保持逐字不变。 */
function wrappedSummary(hit: {
  source: string;
  sourceRef: string;
  sourceName: string;
  content: string;
}): string | undefined {
  if (!hit.source || !hit.sourceRef || !hit.sourceName || !hit.content) return undefined;
  return wrapUntrustedData({ kind: hit.source, sourceRef: hit.sourceRef, content: hit.content });
}

function isoTime(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const text = String(value);
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? text : parsed.toISOString();
}

function normalizeStatus(value: string | undefined, kind: string, lastSyncedAt: string | null): SourceSyncStatus {
  const status = value && SYNC_STATUSES.has(value as SourceSyncStatus)
    ? (value as SourceSyncStatus)
    : 'registered';
  // 没有真实抓取时间就不能显示 synced，尤其 api 源不能靠登记冒充已同步。
  if (status === 'synced' && !lastSyncedAt && kind === 'api') return 'registered';
  return status;
}

function isMissingSchemaError(err: unknown): boolean {
  const code = typeof err === 'object' && err !== null && 'code' in err
    ? (err as { code?: string }).code
    : undefined;
  return code === '42P01' || code === '42703';
}

async function loadSourceStatuses(ownerId: string, sourceIds: string[]): Promise<Map<string, SourceStatus>> {
  if (sourceIds.length === 0) return new Map();
  try {
    const rows = await db
      .select({
        id: knowledgeSources.id,
        syncStatus: knowledgeSources.syncStatus,
        syncError: knowledgeSources.syncError,
        lastSyncedAt: knowledgeSources.lastSyncedAt,
        sourceTime: knowledgeSources.sourceTime,
      })
      .from(knowledgeSources)
      .where(and(eq(knowledgeSources.ownerId, ownerId), inArray(knowledgeSources.id, sourceIds)));
    return new Map(rows.map((row) => [row.id, {
      syncStatus: normalizeStatus(row.syncStatus, 'api', isoTime(row.lastSyncedAt)),
      syncError: row.syncError,
      lastSyncedAt: isoTime(row.lastSyncedAt),
      sourceTime: isoTime(row.sourceTime),
    }]));
  } catch (err) {
    if (isMissingSchemaError(err)) return new Map();
    throw err;
  }
}

async function loadChunks(
  ownerId: string,
  projectId: string,
  sourceIds: string[],
): Promise<SearchChunk[]> {
  if (sourceIds.length === 0) return [];
  try {
    const rows = await db
      .select({
        id: knowledgeChunks.id,
        sourceId: knowledgeChunks.sourceId,
        ownerId: knowledgeChunks.ownerId,
        projectId: knowledgeChunks.projectId,
        chunkIndex: knowledgeChunks.chunkIndex,
        content: knowledgeChunks.content,
        sourceTime: knowledgeChunks.sourceTime,
      })
      .from(knowledgeChunks)
      .where(and(
        eq(knowledgeChunks.ownerId, ownerId),
        inArray(knowledgeChunks.sourceId, sourceIds),
        or(isNull(knowledgeChunks.projectId), eq(knowledgeChunks.projectId, projectId)),
      ));
    return rows;
  } catch (err) {
    if (isMissingSchemaError(err)) return [];
    throw err;
  }
}

function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const length = Math.min(a.length, b.length);
  if (length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < length; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function keywordMatched(lower: string, tokens: readonly string[]): string[] {
  return tokens.filter((token) => lower.includes(token));
}

function statusForSource(
  source: SearchSource,
  statusMap: Map<string, SourceStatus>,
): SourceStatus {
  const injected = source as SearchSource & { syncStatus?: string };
  const fromDb = statusMap.get(source.id);
  const rawStatus = injected.syncStatus ?? fromDb?.syncStatus ?? 'registered';
  const rawError = source.syncError ?? fromDb?.syncError ?? '';
  const lastSyncedAt = isoTime(source.lastSyncedAt) ?? fromDb?.lastSyncedAt ?? null;
  return {
    syncStatus: normalizeStatus(rawStatus, source.kind, lastSyncedAt),
    syncError: rawError,
    lastSyncedAt,
    sourceTime: isoTime(source.sourceTime) ?? fromDb?.sourceTime ?? null,
  };
}

function dedupeHits(hits: InternalHit[], hybrid: boolean): InternalHit[] {
  const seen = new Map<string, InternalHit>();
  for (const hit of hits) {
    // 无分块时保持原「按内容去重、保留先出现」的关键词行为；有分块时同一出处的
    // 高分命中优先，避免 BM25 结果被先出现的短关键词命中盖掉。
    const key = hybrid ? `${hit.sourceRef}\u0000${hit.content.trim()}` : hit.content.trim();
    const previous = seen.get(key);
    if (!previous || (hybrid && hit.score > previous.score)) seen.set(key, hit);
  }
  return [...seen.values()];
}

/**
 * 按查询检索某项目的知识源。只读启用状态的知识源，且按 ownerId 归属隔离。
 */
export async function searchKnowledge(
  ownerId: string,
  projectId: string,
  query: string,
  options?: SearchOptions,
): Promise<ResearchResult> {
  const injection = options?.injected;
  const owns = injection?.ownsProject !== undefined
    ? injection.ownsProject
    : await ownsProject(ownerId, projectId);
  // 入口即归属校验：他人项目不返回任何检索结果（与其他仓储同一纪律）
  if (!owns) return { hits: [], sourceCount: 0, empty: true };

  // 全局知识源（project_id 为空）与本项目知识源都能用
  const [allSources, cards] = injection
    ? [
        (injection.sources ?? []).filter((s) => s.ownerId === undefined || s.ownerId === ownerId),
        (injection.cards ?? []).filter((c) => c.ownerId === undefined || c.ownerId === ownerId),
      ]
    : await Promise.all([
        listKnowledgeSources(ownerId),
        listIdeaCards(ownerId, projectId),
      ]);
  const sources = allSources.filter(
    (s) => (s.enabled ?? true) && (!s.projectId || s.projectId === projectId),
  );
  // 撤销即删（Q8）：从已禁用/已撤销知识源落库的素材卡不再参与检索。
  // 卡片本身不物理删（思想资产归作者），但撤销后不应继续被 AI 拿来引用。
  const revokedRefs = new Set(allSources.filter((s) => (s.enabled ?? true) === false).map((s) => s.id));
  const tokens = queryTokens(query);
  const supports = query.trim().slice(0, 120);
  const limit = options?.limit ?? 5;
  const hits: InternalHit[] = [];

  const statusMap = injection
    ? new Map<string, SourceStatus>(
        sources.map((source) => {
          const extra = injection.sourceStatuses?.[source.id];
          const merged: SearchSource = { ...source, ...(extra ?? {}) };
          return [source.id, statusForSource(merged, new Map())];
        }),
      )
    : await loadSourceStatuses(ownerId, sources.map((s) => s.id));

  for (const source of sources) {
    if (!source.content.trim()) continue;
    const status = statusMap.get(source.id) ?? statusForSource(source, new Map());
    for (const passage of splitPassages(source.content)) {
      const lower = passage.toLowerCase();
      const matched = keywordMatched(lower, tokens);
      const score = matched.length;
      if (score === 0) continue;
      const summary = {
        source: sourceKindFor(source.kind) as ResearchHit['source'],
        sourceRef: source.id,
        sourceName: source.name,
        content: passage.slice(0, 240),
      };
      const wrapped = wrappedSummary(summary);
      hits.push({
        ...summary,
        ...(wrapped ? { wrappedContent: wrapped } : {}),
        tag: 'evidence',
        supports,
        counter: extractCounter(passage),
        score,
        matchKind: 'keyword',
        relevanceBasis: `keyword:${matched.join(',')}`,
        evidenceRole: 'background',
        sourceTime: status.sourceTime,
        syncStatus: status.syncStatus,
        syncError: status.syncError,
        matchedTokens: matched,
      });
    }
  }

  // 已带的资料类素材卡也参与检索，反证从卡里带出，不重新编造
  for (const card of cards) {
    if (card.source !== 'knowledge' && card.source !== 'external') continue;
    if (card.projectId && card.projectId !== projectId) continue;
    if (card.sourceRef && revokedRefs.has(card.sourceRef)) continue;
    const lower = card.content.toLowerCase();
    const matched = keywordMatched(lower, tokens);
    const score = matched.length;
    if (score === 0) continue;
    const summary = {
      source: card.source as ResearchHit['source'],
      sourceRef: card.sourceRef || card.id,
      sourceName: card.sourceRef ? '知识卡片' : '已存素材',
      content: card.content.slice(0, 240),
    };
    const wrapped = wrappedSummary(summary);
    hits.push({
      ...summary,
      ...(wrapped ? { wrappedContent: wrapped } : {}),
      tag: card.tag,
      supports,
      counter: card.counter,
      score,
      matchKind: 'keyword',
      relevanceBasis: `keyword:${matched.join(',')}`,
      evidenceRole: 'background',
      sourceTime: null,
      matchedTokens: matched,
    });
  }

  let chunks: SearchChunk[] = [];
  if (options?.enableBm25 !== false) {
    const allowedSourceIds = new Set(sources.map((s) => s.id));
    chunks = injection?.chunks
      ? injection.chunks.filter(
          (chunk) =>
            (chunk.ownerId === undefined || chunk.ownerId === ownerId) &&
            allowedSourceIds.has(chunk.sourceId) &&
            (!chunk.projectId || chunk.projectId === projectId),
        )
      : await loadChunks(ownerId, projectId, [...allowedSourceIds]);
  }

  if (chunks.length > 0 && tokens.length > 0) {
    const sourceById = new Map(sources.map((s) => [s.id, s]));
    const documents = chunks.map((chunk) => ({
      chunkId: chunk.id,
      tokens: chunk.tokens ?? queryTokens(chunk.content),
    }));
    const ranked = bm25Rank(tokens, documents);
    const rankedByChunk = new Map(ranked.map((candidate) => [candidate.chunkId, candidate]));

    // 可选语义层：provider 完全由调用方注入；默认不启用，不产生任何外部请求。
    let queryVector: readonly number[] | null = null;
    if (options?.embeddingProvider) {
      try {
        queryVector = await options.embeddingProvider.embed(query);
      } catch {
        queryVector = null;
      }
    }

    for (const chunk of chunks) {
      const source = sourceById.get(chunk.sourceId);
      if (!source || revokedRefs.has(source.id)) continue;
      const candidate = rankedByChunk.get(chunk.id);
      const lower = chunk.content.toLowerCase();
      const keywordOverlap = keywordMatched(lower, tokens);
      const status = statusMap.get(source.id) ?? statusForSource(source, new Map());
      let semanticSimilarity = 0;
      if (!candidate && queryVector && options?.embeddingProvider) {
        try {
          const vector = await options.embeddingProvider.embed(chunk.content);
          semanticSimilarity = cosineSimilarity(queryVector, vector);
        } catch {
          semanticSimilarity = 0;
        }
      }
      if (!candidate && semanticSimilarity < 0.55) continue;

      const matched = [...new Set([...(candidate?.matchedTokens ?? []), ...keywordOverlap])];
      const bm25Score = (candidate?.score ?? 0) * 2;
      const semanticScore = semanticSimilarity >= 0.55 ? semanticSimilarity : 0;
      const score = keywordOverlap.length + bm25Score + semanticScore;
      if (score <= 0) continue;
      const summary = {
        source: sourceKindFor(source.kind) as ResearchHit['source'],
        sourceRef: source.id,
        sourceName: source.name,
        content: chunk.content.slice(0, 240),
      };
      const wrapped = wrappedSummary(summary);
      const matchKind: ResearchHit['matchKind'] = candidate ? 'bm25' : 'semantic';
      hits.push({
        ...summary,
        ...(wrapped ? { wrappedContent: wrapped } : {}),
        tag: 'evidence',
        supports,
        counter: extractCounter(chunk.content),
        score,
        matchKind,
        relevanceBasis: candidate
          ? `bm25:${matched.join(',')}${keywordOverlap.length ? ';keyword' : ''}`
          : `semantic:${semanticSimilarity.toFixed(3)}`,
        evidenceRole: 'background',
        sourceTime: isoTime(chunk.sourceTime) ?? status.sourceTime,
        syncStatus: status.syncStatus,
        syncError: status.syncError,
        matchedTokens: matched,
        semanticSimilarity,
      });
    }
  }

  // 常见词（在文档中反复出现）只说明主题重合，不足以支撑论点；用全局词频判定，
  // 避免噪音源因反复写同一个热词被当成有效论据。
  const docTexts = [
    ...sources.map((s) => s.content),
    ...cards.filter((c) => c.source === 'knowledge' || c.source === 'external').map((c) => c.content),
    ...chunks.map((c) => c.content),
  ];
  const docFrequency = new Map<string, number>();
  for (const text of docTexts) {
    for (const token of new Set(queryTokens(text))) {
      docFrequency.set(token, (docFrequency.get(token) ?? 0) + 1);
    }
  }
  const commonThreshold = Math.max(3, docTexts.length * 0.08);
  const commonTokens = new Set(
    [...docFrequency.entries()].filter(([, n]) => n > commonThreshold).map(([token]) => token),
  );

  const unique = dedupeHits(hits, chunks.length > 0);
  for (const hit of unique) {
    const onlyCommon = hit.matchedTokens.length > 0 && hit.matchedTokens.every((t) => commonTokens.has(t));
    const counterMatched = hit.counter
      ? queryTokens(hit.counter).some((token) => tokens.includes(token))
      : false;
    const belowThreshold = hit.score < RELEVANCE_SCORE_THRESHOLD ||
      (hit.semanticSimilarity !== undefined && hit.semanticSimilarity < 0.55);
    hit.evidenceRole = onlyCommon || belowThreshold
      ? 'irrelevant'
      : counterMatched
        ? 'counter'
        : 'support';
    if (onlyCommon) hit.relevanceBasis = `${hit.relevanceBasis ?? ''};低区分度命中`;
  }

  unique.sort((a, b) => b.score - a.score);
  return {
    hits: unique.slice(0, limit).map((hit) => {
      const { matchedTokens: _matchedTokens, semanticSimilarity: _semanticSimilarity, ...publicHit } = hit;
      return publicHit;
    }),
    sourceCount: sources.length,
    empty: unique.length === 0,
  };
}
