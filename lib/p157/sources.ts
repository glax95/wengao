import 'server-only';
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, ne } from 'drizzle-orm';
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
  /** 用户主动深挖时的范围词；只做关键词过滤，不是用户输入的选题标题 */
  keyword?: string | undefined;
  includeInsights?: boolean | undefined;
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

/** 一次盘点全部授权范围内来源；失败的文件类型不影响其他类型，但异常照常上抛。 */
export async function collectDiscoverySources(
  ownerId: string,
  scope: DiscoveryScope = {},
): Promise<{ sources: DiscoverySource[]; counts: Record<string, number>; truncated: boolean }> {
  const cap = Math.min(40, Math.max(3, scope.limitPerType ?? 12));
  const keyword = scope.keyword?.trim().toLowerCase() ?? '';
  const result: DiscoverySource[] = [];
  const push = (type: DiscoverySourceType, id: string, title: string, raw: string, at: string) => {
    if (!wanted(type, scope) || !inScope(at, scope)) return;
    const text = clip(raw);
    if (!text) return;
    if (keyword && !`${title} ${text}`.toLowerCase().includes(keyword)) return;
    result.push({ type, id, title: clip(title, 120), text, at: dateStr(at), fingerprint: fingerprintOf(text) });
  };

  if (wanted('daily_entry', scope)) {
    const rows = await db.select().from(dailyEntries)
      .where(and(eq(dailyEntries.ownerId, ownerId), isNull(dailyEntries.deletedAt)))
      .orderBy(desc(dailyEntries.localDate))
      .limit(cap);
    // 标题只用日期：UI 前缀（如「记一笔」）会在主题聚类里制造伪共现。
    for (const r of rows) push('daily_entry', r.id, r.localDate, r.currentText || r.rawInput, r.localDate);
  }

  if (wanted('knowledge_source', scope)) {
    const rows = await db.select().from(knowledgeSources)
      .where(and(eq(knowledgeSources.ownerId, ownerId), eq(knowledgeSources.enabled, true)))
      .orderBy(desc(knowledgeSources.createdAt))
      .limit(cap);
    for (const r of rows) push('knowledge_source', r.id, r.name, r.content, dateStr(r.sourceTime ?? r.createdAt));
  }

  if (wanted('idea_card', scope)) {
    const rows = await db.select().from(ideaCards)
      .where(and(eq(ideaCards.ownerId, ownerId), ne(ideaCards.status, 'excluded')))
      .orderBy(desc(ideaCards.createdAt))
      .limit(cap);
    for (const r of rows) push('idea_card', r.id, r.tag, r.content, dateStr(r.createdAt));
  }

  if (wanted('writing_output', scope)) {
    const rows = await db.select({
      id: writingOutputs.id, title: writingOutputs.title, status: writingOutputs.workflowStatus,
      createdAt: writingOutputs.createdAt,
    })
      .from(writingOutputs)
      .where(and(eq(writingOutputs.ownerId, ownerId), ne(writingOutputs.workflowStatus, 'archived')))
      .orderBy(desc(writingOutputs.createdAt))
      .limit(cap);
    const outputIds = rows.map((r) => r.id);
    const blocks = outputIds.length > 0
      ? await db.select({ outputId: outputBlocks.outputId, plainText: outputBlocks.plainText })
        .from(outputBlocks)
        .where(and(eq(outputBlocks.ownerId, ownerId), inArray(outputBlocks.outputId, outputIds)))
        .orderBy(desc(outputBlocks.contentVersion), asc(outputBlocks.ordinal))
      : [];
    const latestText = new Map<string, string>();
    for (const b of blocks) if (!latestText.has(b.outputId)) latestText.set(b.outputId, b.plainText);
    for (const r of rows) {
      // 同样不把「草稿/作品」这类 UI 前缀塞进标题，避免聚类出无意义主题。
      push('writing_output', r.id, r.title, latestText.get(r.id) || r.title, dateStr(r.createdAt));
    }
  }

  if (wanted('topic', scope)) {
    const rows = await db.select().from(topics)
      .where(eq(topics.ownerId, ownerId))
      .orderBy(desc(topics.createdAt))
      .limit(cap);
    for (const r of rows) push('topic', r.id, r.title || '未命名选题', `${r.summary}\n${r.coreQuestion}\n${r.coreAngle}\n${r.rawInput}`, dateStr(r.createdAt));
  }

  if (scope.includeInsights && wanted('thought_insight', scope)) {
    const rows = await db.select().from(thoughtInsights)
      .where(eq(thoughtInsights.ownerId, ownerId))
      .orderBy(desc(thoughtInsights.createdAt))
      .limit(cap);
    for (const r of rows) push('thought_insight', r.id, r.title, `${r.summary}\n${r.interpretation}`, dateStr(r.createdAt));
  }

  const counts: Record<string, number> = {};
  for (const s of result) counts[s.type] = (counts[s.type] ?? 0) + 1;
  return { sources: result, counts, truncated: Object.values(counts).some((n) => n >= cap) };
}

/** 候选中引用了未收集/越权来源时整条拒绝，不让模型编造来源进入库。 */
export function sourceWhitelist(sources: DiscoverySource[]): Set<string> {
  return new Set(sources.map((s) => `${s.type}:${s.id}`));
}

/** Worker 用：列出存在待处理增量信号的 owner，按最早信号分组。 */
export async function listOwnersWithPendingSourceEvents(limit = 8): Promise<Array<{ ownerId: string }>> {
  return db.selectDistinct({ ownerId: p157SourceEvents.ownerId })
    .from(p157SourceEvents)
    .where(isNull(p157SourceEvents.processedAt))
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

/** Worker 批处理：列出未处理的增量标记。 */
export async function listPendingSourceEvents(ownerId: string, limit = 30) {
  return db.select().from(p157SourceEvents)
    .where(and(eq(p157SourceEvents.ownerId, ownerId), isNull(p157SourceEvents.processedAt)))
    .orderBy(p157SourceEvents.createdAt)
    .limit(limit);
}

/** 处理成功后打完成标记；失败保持未处理，由重试/下次扫描兜底。 */
export async function markSourceEventsProcessed(ownerId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.update(p157SourceEvents)
    .set({ processedAt: new Date() })
    .where(and(eq(p157SourceEvents.ownerId, ownerId), inArray(p157SourceEvents.id, ids)));
}
