import 'server-only';
import { and, desc, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  ideaCards,
  ideaRelations,
  knowledgeSources,
  projects,
  type KnowledgeSourceFullRow,
} from '@/lib/db/schema';
import { bm25Rank } from '@/lib/agent/bm25';
import { queryTokens } from '@/lib/agent/research';

/**
 * P10.4 长期个人知识上下文：同一作者跨项目检索已确认思想资产、知识源与关系。
 *
 * 纪律：只按 owner 取数；excluded 资产与未确认关系默认不进已确认集合；
 * 每条结果带来源项目与原文位置，可回溯；资料发布时间与落库时间分开，过期标 stale 不当当前事实。
 *
 * P11.4b 修订：先按 owner/状态/时间/类型/项目在 SQL 里过滤出有限候选（不再整表读入内存），
 * 再用 BM25 打分排序；返回带来源项目、出处、版本、确认状态、关系方向、sourceTime、stale 与
 * 时效口径；结果数与 token 预算可控。
 */

export type PersonalQuery = {
  projectId?: string | undefined;
  query?: string | undefined;
  topic?: string | undefined;
  source?: string | undefined;
  objectType?: string | undefined;
  status?: string | undefined;
  relationType?: string | undefined;
  /** 只看未过期来源；默认 false（过期仍可查，但标 stale） */
  currentOnly?: boolean | undefined;
  includeExcluded?: boolean | undefined;
  /** 只要某几类（idea / relation / knowledge） */
  kinds?: ReadonlyArray<'idea' | 'relation' | 'knowledge'> | undefined;
  limit?: number | undefined;
  /** 结果 token 预算（按字符数/2 估算），超预算即截断 */
  tokenBudget?: number | undefined;
};

export type PersonalTimeliness =
  | 'current'
  | 'stale'
  | 'unverified'
  | 'author-thought';

export type PersonalKnowledgeHit = {
  id: string;
  kind: 'idea' | 'relation' | 'knowledge';
  projectId: string;
  projectTitle: string;
  title: string;
  source: string;
  sourceRef: string;
  content: string;
  objectType: string | null;
  status: string | null;
  relationType: string | null;
  /** 关系方向：outgoing=本项目资产指向它，incoming=它指向本项目资产 */
  relationDirection: 'outgoing' | 'incoming' | null;
  /** 是否作者已确认（excluded 与未确认 AI 关系恒 false） */
  confirmed: boolean;
  /** 来源版本/版本号（知识源 sync 版本或资产创建版本），无法判断为 null */
  version: string | null;
  sourceTime: string | null;
  createdAt: string;
  stale: boolean;
  /** 时效口径：作者思想不按资料时效判定；资料缺发布时间标「时效未核验」 */
  timeliness: PersonalTimeliness;
  syncStatus: string | null;
  /** BM25 分数；无查询词时为 0 */
  score: number;
};

const STALE_DAYS = 365;
const MAX_CANDIDATES = 400;
const DEFAULT_TOKEN_BUDGET = 1200;

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
const staleBy = (time: Date | null): boolean => Boolean(time && Date.now() - time.getTime() > STALE_DAYS * 86400000);
/** token 估算：中文约 0.5 token/字，够用于预算截断，不追求精确分词。 */
const estimateTokens = (text: string): number => Math.ceil(text.length / 2);

function timelinessOf(kind: 'idea' | 'relation' | 'knowledge', sourceTime: Date | null): {
  timeliness: PersonalTimeliness; stale: boolean;
} {
  if (kind !== 'knowledge') {
    // 作者自己的判断与关系：不按资料发布时间判过期，但明确写出口径，避免被当成新鲜事实。
    return { timeliness: 'author-thought', stale: false };
  }
  if (!sourceTime) return { timeliness: 'unverified', stale: false };
  return staleBy(sourceTime)
    ? { timeliness: 'stale', stale: true }
    : { timeliness: 'current', stale: false };
}

/** 关键词按空白拆成若干包含条件（OR），避免整句 like 过窄把命中的候选全过滤掉。 */
function likeTerms(text: string): string[] {
  return text.split(/\s+/).map((t) => t.trim()).filter((t) => t.length > 0);
}

/**
 * 按 owner 与可选筛选条件搜索跨项目个人知识上下文，每条结果带来源项目与原文位置。
 * 先在 SQL 过滤出有限候选，再 BM25 排序，最后按结果数与 token 预算截断。
 */
export async function searchPersonalKnowledge(
  ownerId: string,
  queryOptions: PersonalQuery = {},
): Promise<PersonalKnowledgeHit[]> {
  const limit = Math.max(1, Math.min(200, queryOptions.limit ?? 50));
  const candidateLimit = Math.min(MAX_CANDIDATES, limit * 6);
  // 关系类型过滤是关系独有的，指定后不再混入资产/资料，避免返回一堆 relationType=null 的条目。
  const kinds = queryOptions.relationType
    ? (['relation'] as const)
    : (queryOptions.kinds ?? ['idea', 'relation', 'knowledge']);
  const terms = likeTerms(queryOptions.query?.trim() ?? '');
  const topicTerms = likeTerms(queryOptions.topic?.trim() ?? '');

  const ownedProjects = await db.select({ id: projects.id, title: projects.title })
    .from(projects)
    .where(eq(projects.ownerId, ownerId));
  const projectTitles = new Map(ownedProjects.map((p) => [p.id, p.title]));

  const hits: PersonalKnowledgeHit[] = [];

  /* ---------------------------- 思想资产 ---------------------------- */
  if (kinds.includes('idea')) {
    const filters = [eq(ideaCards.ownerId, ownerId)];
    if (!queryOptions.includeExcluded) filters.push(ne(ideaCards.status, 'excluded'));
    if (queryOptions.projectId) filters.push(eq(ideaCards.projectId, queryOptions.projectId));
    if (queryOptions.objectType) filters.push(eq(ideaCards.objectType, queryOptions.objectType));
    if (queryOptions.status) filters.push(eq(ideaCards.status, queryOptions.status));
    if (queryOptions.source) filters.push(eq(ideaCards.source, queryOptions.source));
    if (terms.length > 0) {
      filters.push(or(
        ...terms.map((t) => ilike(ideaCards.content, `%${t}%`)),
        ...terms.map((t) => ilike(ideaCards.tag, `%${t}%`)),
      )!);
    }
    for (const t of topicTerms) filters.push(ilike(ideaCards.content, `%${t}%`));
    const cards = await db.select().from(ideaCards)
      .where(and(...filters))
      .orderBy(desc(ideaCards.createdAt))
      .limit(candidateLimit);
    for (const c of cards) {
      const time = timelinessOf('idea', null);
      hits.push({
        id: c.id,
        kind: 'idea',
        projectId: c.projectId,
        projectTitle: projectTitles.get(c.projectId) ?? '已删除的项目',
        title: c.tag,
        source: c.source,
        sourceRef: c.sourceRef || `idea:${c.id}`,
        content: c.content,
        objectType: c.objectType,
        status: c.status,
        relationType: null,
        relationDirection: null,
        confirmed: c.status === 'confirmed' || c.source === 'confirmed' || c.source === 'user',
        version: null,
        sourceTime: null,
        createdAt: iso(c.createdAt) ?? '',
        stale: false,
        timeliness: time.timeliness,
        syncStatus: null,
        score: 0,
      });
    }
  }

  /* ------------------------------ 关系 ------------------------------ */
  if (kinds.includes('relation')) {
    const filters = [
      eq(ideaRelations.ownerId, ownerId),
      eq(ideaRelations.status, 'confirmed'),
    ];
    if (queryOptions.projectId) filters.push(eq(ideaRelations.projectId, queryOptions.projectId));
    if (queryOptions.relationType) filters.push(eq(ideaRelations.relationType, queryOptions.relationType));
    const relations = await db.select({
      relation: ideaRelations,
      targetContent: ideaCards.content,
      targetType: ideaCards.objectType,
      targetProject: ideaCards.projectId,
    }).from(ideaRelations)
      .innerJoin(ideaCards, eq(ideaCards.id, ideaRelations.toIdeaId))
      .where(and(...filters))
      .orderBy(desc(ideaRelations.createdAt))
      .limit(candidateLimit);
    for (const row of relations) {
      const r = row.relation;
      const time = timelinessOf('relation', null);
      hits.push({
        id: r.id,
        kind: 'relation',
        projectId: r.projectId,
        projectTitle: projectTitles.get(r.projectId) ?? '已删除的项目',
        title: `关系：${r.relationType}`,
        source: r.source,
        sourceRef: `relation:${r.id}`,
        content: `${row.targetContent}（与 ${r.reason || '已确认关系'} 相关）`,
        objectType: row.targetType,
        status: r.status,
        relationType: r.relationType,
        relationDirection: row.targetProject === r.projectId ? 'outgoing' : 'incoming',
        confirmed: r.status === 'confirmed',
        version: null,
        sourceTime: null,
        createdAt: iso(r.createdAt) ?? '',
        stale: false,
        timeliness: time.timeliness,
        syncStatus: null,
        score: 0,
      });
    }
  }

  /* ----------------------------- 知识源 ----------------------------- */
  if (kinds.includes('knowledge')) {
    const filters = [eq(knowledgeSources.ownerId, ownerId), eq(knowledgeSources.enabled, true)];
    if (queryOptions.projectId) {
      filters.push(or(isNull(knowledgeSources.projectId), eq(knowledgeSources.projectId, queryOptions.projectId))!);
    }
    if (queryOptions.source) filters.push(eq(knowledgeSources.kind, queryOptions.source));
    if (queryOptions.currentOnly) {
      filters.push(sql`(${knowledgeSources.sourceTime} is null or ${knowledgeSources.sourceTime} > now() - ${sql.raw(`interval '${STALE_DAYS} days'`)})`);
    }
    if (terms.length > 0) {
      filters.push(or(
        ...terms.map((t) => ilike(knowledgeSources.content, `%${t}%`)),
        ...terms.map((t) => ilike(knowledgeSources.name, `%${t}%`)),
      )!);
    }
    for (const t of topicTerms) filters.push(ilike(knowledgeSources.content, `%${t}%`));
    const sources = await db.select().from(knowledgeSources)
      .where(and(...filters))
      .orderBy(desc(knowledgeSources.createdAt))
      .limit(candidateLimit) as KnowledgeSourceFullRow[];
    for (const s of sources) {
      const time = timelinessOf('knowledge', s.sourceTime);
      if (queryOptions.currentOnly && time.stale) continue;
      hits.push({
        id: s.id,
        kind: 'knowledge',
        projectId: s.projectId ?? '',
        projectTitle: s.projectId ? (projectTitles.get(s.projectId) ?? '已删除的项目') : '我的知识库',
        title: s.name,
        source: s.kind,
        sourceRef: `knowledge:${s.id}`,
        content: s.content.slice(0, 500),
        objectType: null,
        status: null,
        relationType: null,
        relationDirection: null,
        confirmed: true,
        version: s.syncStatus ?? null,
        sourceTime: iso(s.sourceTime),
        createdAt: iso(s.createdAt) ?? '',
        stale: time.stale,
        timeliness: time.timeliness,
        syncStatus: s.syncStatus,
        score: 0,
      });
    }
  }

  const needle = queryOptions.query?.trim() ?? '';
  // 与旧口径一致：source / objectType / status 是对全部命中的统一筛选，非本类命中一并剔除。
  const scoped = hits.filter((h) => (queryOptions.source ? h.source === queryOptions.source : true))
    .filter((h) => (queryOptions.objectType ? h.objectType === queryOptions.objectType : true))
    .filter((h) => (queryOptions.status ? h.status === queryOptions.status : true));
  const ranked = needle
    ? rankByBm25(scoped, needle)
    : scoped.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return applyTokenBudget(ranked, queryOptions.tokenBudget ?? DEFAULT_TOKEN_BUDGET, limit);
}

/** BM25 打分：分数为 0 的视为不相关，直接不注入；同分按时间新者优先。 */
function rankByBm25(hits: PersonalKnowledgeHit[], query: string): PersonalKnowledgeHit[] {
  const tokens = queryTokens(query);
  if (tokens.length === 0) return hits.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const documents = hits.map((h) => ({
    chunkId: h.id,
    tokens: queryTokens(`${h.title} ${h.content} ${h.projectTitle} ${h.sourceRef}`),
  }));
  const scores = new Map(bm25Rank(tokens, documents).map((c) => [c.chunkId, c.score]));
  return hits
    .map((h) => ({ ...h, score: scores.get(h.id) ?? 0 }))
    .filter((h) => h.score > 0)
    .sort((a, b) => b.score - a.score || b.createdAt.localeCompare(a.createdAt));
}

/** 结果数与 token 预算双重截断：先按条数，再按累计估算 token。 */
function applyTokenBudget(
  hits: PersonalKnowledgeHit[],
  tokenBudget: number,
  limit: number,
): PersonalKnowledgeHit[] {
  const out: PersonalKnowledgeHit[] = [];
  let used = 0;
  for (const hit of hits) {
    if (out.length >= limit) break;
    const cost = estimateTokens(`${hit.projectTitle}${hit.title}${hit.content}`);
    if (out.length > 0 && used + cost > tokenBudget) break;
    used += cost;
    out.push(hit);
  }
  return out;
}

export type PersonalKnowledgeBatch = {
  hits: PersonalKnowledgeHit[];
  /** 实际返回条数 */
  count: number;
  /** 估算 token 数 */
  tokens: number;
  /** 预算上限 */
  tokenBudget: number;
  /** 是否因预算或结果数被截断 */
  truncated: boolean;
};

/**
 * 带预算元信息的批量检索，供写作上下文装配使用（要有结果数与 token 预算可控）。
 * 传入 kinds 只取需要的类别，避免思想教练/研究员拿到无关资料类型。
 */
export async function collectPersonalKnowledge(
  ownerId: string,
  queryOptions: PersonalQuery = {},
): Promise<PersonalKnowledgeBatch> {
  const tokenBudget = queryOptions.tokenBudget ?? DEFAULT_TOKEN_BUDGET;
  const limit = queryOptions.limit ?? 6;
  const hits = await searchPersonalKnowledge(ownerId, { ...queryOptions, limit, tokenBudget });
  const tokens = hits.reduce(
    (sum, h) => sum + estimateTokens(`${h.projectTitle}${h.title}${h.content}`),
    0,
  );
  return {
    hits,
    count: hits.length,
    tokens,
    tokenBudget,
    truncated: hits.length >= limit || tokens >= tokenBudget,
  };
}

/** 只取已确认资产 id（excluded 与未确认关系不进集合），供上下文装配过滤。 */
export async function confirmedPersonalKnowledgeIds(ownerId: string, projectId?: string): Promise<string[]> {
  const filters = [eq(ideaCards.ownerId, ownerId), ne(ideaCards.status, 'excluded')];
  if (projectId) filters.push(ne(ideaCards.projectId, projectId));
  const rows = await db.select({ id: ideaCards.id }).from(ideaCards).where(and(...filters));
  return rows.map((r) => r.id);
}

/** 关系方向兜底：inArray 仅用于调用方已拿到 ids 的批量场景，避免逐条查库。 */
export async function relationsBetween(
  ownerId: string,
  ideaIds: string[],
): Promise<Array<{ id: string; fromIdeaId: string; toIdeaId: string; relationType: string; status: string }>> {
  if (ideaIds.length === 0) return [];
  return db.select({
    id: ideaRelations.id,
    fromIdeaId: ideaRelations.fromIdeaId,
    toIdeaId: ideaRelations.toIdeaId,
    relationType: ideaRelations.relationType,
    status: ideaRelations.status,
  }).from(ideaRelations).where(and(
    eq(ideaRelations.ownerId, ownerId),
    eq(ideaRelations.status, 'confirmed'),
    or(inArray(ideaRelations.fromIdeaId, ideaIds), inArray(ideaRelations.toIdeaId, ideaIds))!,
  ));
}
