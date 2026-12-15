import 'server-only';
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  dailyEntries, ideaCards, knowledgeSources, outputBlocks, p157SourceEvents, p15TopicCandidates,
  thoughtInsights, topics, writingOutputs,
} from '@/lib/db/schema';

/**
 * P15.7B 全内容来源适配层（§5.2）。
 * 严格 owner 隔离、软删除过滤、稳定 id + 类型 + 时间 + 指纹；
 * 只返回摘要片段，原文留在原表，不复制为唯一事实来源。
 */

export const DISCOVERY_SOURCE_TYPES = [
  'daily_entry', 'knowledge_source', 'idea_card', 'writing_output', 'topic', 'thought_insight',
] as const;
export type DiscoverySourceType = (typeof DISCOVERY_SOURCE_TYPES)[number];

export type DiscoverySource = {
  type: DiscoverySourceType;
  id: string;
  title: string;
  text: string;
  at: string;
  fingerprint: string;
};

export type DiscoveryScope = {
  from?: string | undefined;
  to?: string | undefined;
  sourceTypes?: DiscoverySourceType[] | undefined;
  limitPerType?: number | undefined;
  /** P16 §2.2：分页游标（第几页，从 0 起），配合 limitPerType 分批读取全历史 */
  page?: number | undefined;
  /** 用户主动深挖时的范围词；只做关键词过滤，不是用户输入的选题标题 */
  keyword?: string | undefined;
  includeInsights?: boolean | undefined;
};

/** P16 扫描结果：真实扫描数/截断类型/是否有更多/失败来源，供 UI 如实展示。 */
export type CollectedSources = {
  sources: DiscoverySource[];
  counts: Record<string, number>;
  truncated: boolean;
  truncatedTypes: string[];
  hasMore: boolean;
  failedSources: string[];
};

export function sourceFingerprint(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

const fingerprintOf = sourceFingerprint;

/** 来源入库/打标共用的摘要口径，保证增量指纹与盘点指纹一致。 */
export function sourcePreview(text: string, max = 900): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

const clip = sourcePreview;

function inScope(at: string, scope: DiscoveryScope): boolean {
  if (scope.from && at.slice(0, 10) < scope.from) return false;
  if (scope.to && at.slice(0, 10) > scope.to) return false;
  return true;
}

function wanted(type: DiscoverySourceType, scope: DiscoveryScope): boolean {
  return !scope.sourceTypes || scope.sourceTypes.includes(type);
}

const dateStr = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d ?? ''));

/**
 * P16 §2.2：一次盘点授权范围内来源。
 * - 日期过滤下推到 SQL（不再先 LIMIT 后应用层过滤，老素材可被检索到）；
 * - 游标分页：offset = page * cap，多取 1 条判定 hasMore，不再「最新 N 条」冒充全库；
 * - 写作作品聚合当前有效版本的全部正文块（按 contentVersion 取最新、ordinal 拼接）；
 * - 每类来源独立 try/catch：失败来源记录到 failedSources，不影响其他类型。
 */
export async function collectDiscoverySources(
  ownerId: string,
  scope: DiscoveryScope = {},
): Promise<CollectedSources> {
  const cap = Math.min(40, Math.max(3, scope.limitPerType ?? 12));
  const page = Math.max(0, Math.trunc(scope.page ?? 0));
  const offset = page * cap;
  const fetchLimit = cap + 1; // 多取一条判定是否还有更多
  const keyword = scope.keyword?.trim().toLowerCase() ?? '';
  const result: DiscoverySource[] = [];
  const failedSources: string[] = [];
  const truncatedTypes = new Set<string>();

  const push = (type: DiscoverySourceType, id: string, title: string, raw: string, at: string) => {
    if (!wanted(type, scope) || !inScope(at, scope)) return;
    const text = clip(raw);
    if (!text) return;
    if (keyword && !`${title} ${text}`.toLowerCase().includes(keyword)) return;
    result.push({ type, id, title: clip(title, 120), text, at: dateStr(at), fingerprint: fingerprintOf(text) });
  };
  /** 统一判定「这一类是否还有下一页」：SQL 层返回 cap+1 条即认为有更多。 */
  const pageOf = <T,>(rows: T[], type: DiscoverySourceType): T[] => {
    if (rows.length > cap) { truncatedTypes.add(type); return rows.slice(0, cap); }
    return rows;
  };

  try {
    if (wanted('daily_entry', scope)) {
      const conds = [eq(dailyEntries.ownerId, ownerId), isNull(dailyEntries.deletedAt)];
      if (scope.from) conds.push(gte(dailyEntries.localDate, scope.from));
      if (scope.to) conds.push(lte(dailyEntries.localDate, scope.to));
      const rows = pageOf(await db.select().from(dailyEntries)
        .where(and(...conds)).orderBy(desc(dailyEntries.localDate)).limit(fetchLimit).offset(offset), 'daily_entry');
      // 标题只用日期：UI 前缀会在主题聚类里制造伪共现。
      for (const r of rows) push('daily_entry', r.id, r.localDate, r.currentText || r.rawInput, r.localDate);
    }
  } catch { failedSources.push('daily_entry'); }

  try {
    if (wanted('knowledge_source', scope)) {
      const conds = [eq(knowledgeSources.ownerId, ownerId), eq(knowledgeSources.enabled, true)];
      if (scope.from) conds.push(gte(knowledgeSources.createdAt, new Date(`${scope.from}T00:00:00Z`)));
      if (scope.to) conds.push(lte(knowledgeSources.createdAt, new Date(`${scope.to}T23:59:59Z`)));
      const rows = pageOf(await db.select().from(knowledgeSources)
        .where(and(...conds)).orderBy(desc(knowledgeSources.createdAt)).limit(fetchLimit).offset(offset), 'knowledge_source');
      for (const r of rows) push('knowledge_source', r.id, r.name, r.content, dateStr(r.sourceTime ?? r.createdAt));
    }
  } catch { failedSources.push('knowledge_source'); }

  try {
    if (wanted('idea_card', scope)) {
      const conds = [eq(ideaCards.ownerId, ownerId), ne(ideaCards.status, 'excluded')];
      if (scope.from) conds.push(gte(ideaCards.createdAt, new Date(`${scope.from}T00:00:00Z`)));
      if (scope.to) conds.push(lte(ideaCards.createdAt, new Date(`${scope.to}T23:59:59Z`)));
      const rows = pageOf(await db.select().from(ideaCards)
        .where(and(...conds)).orderBy(desc(ideaCards.createdAt)).limit(fetchLimit).offset(offset), 'idea_card');
      for (const r of rows) push('idea_card', r.id, r.tag, r.content, dateStr(r.createdAt));
    }
  } catch { failedSources.push('idea_card'); }

  try {
    if (wanted('writing_output', scope)) {
      const conds = [eq(writingOutputs.ownerId, ownerId), ne(writingOutputs.workflowStatus, 'archived')];
      if (scope.from) conds.push(gte(writingOutputs.createdAt, new Date(`${scope.from}T00:00:00Z`)));
      if (scope.to) conds.push(lte(writingOutputs.createdAt, new Date(`${scope.to}T23:59:59Z`)));
      const rows = pageOf(await db.select({
        id: writingOutputs.id, title: writingOutputs.title, createdAt: writingOutputs.createdAt,
      }).from(writingOutputs).where(and(...conds)).orderBy(desc(writingOutputs.createdAt)).limit(fetchLimit).offset(offset), 'writing_output');
      const outputIds = rows.map((r) => r.id);
      // 每篇作品：取最新 contentVersion 的全部块，按 ordinal 升序拼接成完整正文。
      const fullText = new Map<string, string>();
      if (outputIds.length > 0) {
        const blocks = await db.select({
          outputId: outputBlocks.outputId, plainText: outputBlocks.plainText,
          contentVersion: outputBlocks.contentVersion, ordinal: outputBlocks.ordinal,
        }).from(outputBlocks)
          .where(and(eq(outputBlocks.ownerId, ownerId), inArray(outputBlocks.outputId, outputIds)))
          .orderBy(desc(outputBlocks.contentVersion), asc(outputBlocks.ordinal));
        const latestVersion = new Map<string, number>();
        for (const b of blocks) latestVersion.set(b.outputId, Math.max(latestVersion.get(b.outputId) ?? 0, b.contentVersion));
        for (const b of blocks) {
          if (b.contentVersion !== latestVersion.get(b.outputId)) continue;
          fullText.set(b.outputId, `${fullText.get(b.outputId) ?? ''}${b.plainText}`);
        }
      }
      for (const r of rows) push('writing_output', r.id, r.title, fullText.get(r.id) || r.title, dateStr(r.createdAt));
    }
  } catch { failedSources.push('writing_output'); }

  try {
    if (wanted('topic', scope)) {
      const conds = [eq(topics.ownerId, ownerId)];
      if (scope.from) conds.push(gte(topics.createdAt, new Date(`${scope.from}T00:00:00Z`)));
      if (scope.to) conds.push(lte(topics.createdAt, new Date(`${scope.to}T23:59:59Z`)));
      const rows = pageOf(await db.select().from(topics)
        .where(and(...conds)).orderBy(desc(topics.createdAt)).limit(fetchLimit).offset(offset), 'topic');
      for (const r of rows) push('topic', r.id, r.title || '未命名选题', `${r.summary}\n${r.coreQuestion}\n${r.coreAngle}\n${r.rawInput}`, dateStr(r.createdAt));
    }
  } catch { failedSources.push('topic'); }

  try {
    if (scope.includeInsights && wanted('thought_insight', scope)) {
      const conds = [eq(thoughtInsights.ownerId, ownerId)];
      if (scope.from) conds.push(gte(thoughtInsights.createdAt, new Date(`${scope.from}T00:00:00Z`)));
      if (scope.to) conds.push(lte(thoughtInsights.createdAt, new Date(`${scope.to}T23:59:59Z`)));
      const rows = pageOf(await db.select().from(thoughtInsights)
        .where(and(...conds)).orderBy(desc(thoughtInsights.createdAt)).limit(fetchLimit).offset(offset), 'thought_insight');
      for (const r of rows) push('thought_insight', r.id, r.title, `${r.summary}\n${r.interpretation}`, dateStr(r.createdAt));
    }
  } catch { failedSources.push('thought_insight'); }

  const counts: Record<string, number> = {};
  for (const s of result) counts[s.type] = (counts[s.type] ?? 0) + 1;
  const truncatedTypesList = [...truncatedTypes];
  return {
    sources: result, counts,
    truncated: truncatedTypesList.length > 0,
    truncatedTypes: truncatedTypesList,
    hasMore: truncatedTypesList.length > 0,
    failedSources,
  };
}

/** 候选中引用了未收集/越权来源时整条拒绝，不让模型编造来源进入库。 */
export function sourceWhitelist(sources: DiscoverySource[]): Set<string> {
  return new Set(sources.map((s) => `${s.type}:${s.id}`));
}

/** Worker 用：只列出真正可领取的 owner，不把 processing 事件反复当成待办。 */
export async function listOwnersWithPendingSourceEvents(limit = 8): Promise<Array<{ ownerId: string }>> {
  return db.selectDistinct({ ownerId: p157SourceEvents.ownerId })
    .from(p157SourceEvents)
    .where(and(
      inArray(p157SourceEvents.status, ['pending', 'failed']),
      or(isNull(p157SourceEvents.leaseUntil), lt(p157SourceEvents.leaseUntil, sql`now()`)),
    ))
    .orderBy(p157SourceEvents.ownerId)
    .limit(limit);
}

/** 候选去重时排除已转正式选题或已完成作品的来源，减少重复推荐。 */
export async function loadExistingCandidateKeys(ownerId: string): Promise<Set<string>> {
  const rows = await db.select({ key: p15TopicCandidates.dedupeKey }).from(p15TopicCandidates)
    .where(eq(p15TopicCandidates.ownerId, ownerId));
  return new Set(rows.map((r) => r.key));
}

/** 增量标记：来源写入入口只记录指纹，Worker 合并窗口批处理。 */
export async function markSourceChanged(input: {
  ownerId: string;
  sourceType: DiscoverySourceType;
  sourceId: string;
  fingerprint: string;
}): Promise<void> {
  await db.insert(p157SourceEvents).values({
    ownerId: input.ownerId,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    fingerprint: input.fingerprint,
  }).onConflictDoNothing();
}

/**
 * 写入入口调用的非阻塞包装：增量标记是派生信号，失败不能回滚用户原文。
 * 全量盘点仍会在下次主动发现时扫描全部授权来源，漏标只会少一次提醒，不会丢原文。
 */
export async function tryMarkSourceChanged(input: {
  ownerId: string;
  sourceType: DiscoverySourceType;
  sourceId: string;
  fingerprint: string;
}): Promise<void> {
  try {
    await markSourceChanged(input);
  } catch {
    console.warn('[p157] 来源增量标记失败，已跳过后补扫描', input.sourceType);
  }
}

/** 兼容直接调用：列出可领取的增量标记；Worker 正式批处理见 source-events.ts。 */
export async function listPendingSourceEvents(ownerId: string, limit = 30) {
  return db.select().from(p157SourceEvents)
    .where(and(
      eq(p157SourceEvents.ownerId, ownerId),
      inArray(p157SourceEvents.status, ['pending', 'failed']),
      or(isNull(p157SourceEvents.leaseUntil), lt(p157SourceEvents.leaseUntil, sql`now()`)),
    ))
    .orderBy(p157SourceEvents.createdAt)
    .limit(limit);
}

export { markSourceEventsProcessed } from './source-events';

/**
 * P16 §2.6#7：领取事件后先验证真实来源是否仍可处理。
 * 删除、禁用、越权与不支持的类型都必须落到 skipped，不能让 owner 队列永久空转。
 */
export async function probeSourceEventSource(input: {
  ownerId: string;
  sourceType: string;
  sourceId: string;
}): Promise<{ ok: boolean; reason: string }> {
  const { ownerId, sourceType, sourceId } = input;
  const exists = async (fn: () => Promise<Array<{ id: string }>>) => (await fn()).length > 0;
  try {
    if (sourceType === 'daily_entry') {
      const ok = await exists(() => db.select({ id: dailyEntries.id }).from(dailyEntries)
        .where(and(eq(dailyEntries.ownerId, ownerId), eq(dailyEntries.id, sourceId), isNull(dailyEntries.deletedAt)))
        .limit(1));
      return ok ? { ok: true, reason: '' } : { ok: false, reason: '记一笔记录已删除或不属于当前作者' };
    }
    if (sourceType === 'knowledge_source') {
      const ok = await exists(() => db.select({ id: knowledgeSources.id }).from(knowledgeSources)
        .where(and(eq(knowledgeSources.ownerId, ownerId), eq(knowledgeSources.id, sourceId), eq(knowledgeSources.enabled, true)))
        .limit(1));
      return ok ? { ok: true, reason: '' } : { ok: false, reason: '知识资料已删除、禁用或不属于当前作者' };
    }
    if (sourceType === 'idea_card' || sourceType === 'idea') {
      const ok = await exists(() => db.select({ id: ideaCards.id }).from(ideaCards)
        .where(and(eq(ideaCards.ownerId, ownerId), eq(ideaCards.id, sourceId), ne(ideaCards.status, 'excluded')))
        .limit(1));
      return ok ? { ok: true, reason: '' } : { ok: false, reason: '思想素材已排除或不属于当前作者' };
    }
    if (sourceType === 'writing_output') {
      const ok = await exists(() => db.select({ id: writingOutputs.id }).from(writingOutputs)
        .where(and(
          eq(writingOutputs.ownerId, ownerId), eq(writingOutputs.id, sourceId),
          ne(writingOutputs.workflowStatus, 'archived'), isNull(writingOutputs.archivedAt),
        ))
        .limit(1));
      return ok ? { ok: true, reason: '' } : { ok: false, reason: '写作作品已归档或不属于当前作者' };
    }
    if (sourceType === 'topic') {
      const ok = await exists(() => db.select({ id: topics.id }).from(topics)
        .where(and(eq(topics.ownerId, ownerId), eq(topics.id, sourceId)))
        .limit(1));
      return ok ? { ok: true, reason: '' } : { ok: false, reason: '选题已删除或不属于当前作者' };
    }
    if (sourceType === 'thought_insight') {
      const ok = await exists(() => db.select({ id: thoughtInsights.id }).from(thoughtInsights)
        .where(and(eq(thoughtInsights.ownerId, ownerId), eq(thoughtInsights.id, sourceId)))
        .limit(1));
      return ok ? { ok: true, reason: '' } : { ok: false, reason: '思想洞察不存在或不属于当前作者' };
    }
    if (sourceType === 'message') {
      return { ok: false, reason: '消息来源暂不进入选题扫描，已明确跳过' };
    }
    return { ok: false, reason: `未支持的来源类型：${sourceType}` };
  } catch {
    return { ok: false, reason: '来源状态核验失败，已跳过后补扫描' };
  }
}
