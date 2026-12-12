import 'server-only';
import { createHash } from 'node:crypto';
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  assetExtractionSuggestions,
  confirmationEvents,
  ideaCards,
  knowledgeChunks,
  knowledgeSources,
  messages,
  outputBlocks,
  styleFeedback,
  type ConfirmationEventRow,
} from '@/lib/db/schema';

/**
 * P11.4a 确认事件统一入口：作者确认关系只能引用真实消息 / 操作 / 导入记录。
 * 事件本身仍需二次校验 source_ref 当前仍存在且归属匹配；硬删除的消息立即失效。
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EVENT_TYPES = ['message', 'action', 'import'] as const;
export type ConfirmationEventType = (typeof EVENT_TYPES)[number];

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function isEventType(value: string): value is ConfirmationEventType {
  return (EVENT_TYPES as readonly string[]).includes(value);
}

function hashPayload(eventType: string, sourceRef: string, actor: string): string {
  return createHash('sha256').update(`${eventType}:${sourceRef}:${actor}`).digest('hex');
}

type SourceProbe = { projectId: string | null };

/** 逐类查真实来源；项目可空的作者级知识源允许被任意同作者项目引用。 */
async function probeSource(
  ownerId: string,
  eventType: ConfirmationEventType,
  sourceRef: string,
): Promise<SourceProbe | null> {
  if (!isUuid(sourceRef)) return null;
  if (eventType === 'message') {
    const rows = await db.select({ id: messages.id, projectId: messages.projectId })
      .from(messages)
      .where(and(eq(messages.id, sourceRef), eq(messages.ownerId, ownerId)))
      .limit(1);
    return rows[0] ? { projectId: rows[0].projectId } : null;
  }
  if (eventType === 'action') {
    const userMessage = await db.select({ id: messages.id, projectId: messages.projectId })
      .from(messages)
      .where(and(
        eq(messages.id, sourceRef),
        eq(messages.ownerId, ownerId),
        eq(messages.role, 'user'),
      ))
      .limit(1);
    if (userMessage[0]) return { projectId: userMessage[0].projectId };
    const card = await db.select({ id: ideaCards.id, projectId: ideaCards.projectId })
      .from(ideaCards)
      .where(and(
        eq(ideaCards.id, sourceRef),
        eq(ideaCards.ownerId, ownerId),
        eq(ideaCards.status, 'confirmed'),
      ))
      .limit(1);
    if (card[0]) return { projectId: card[0].projectId };
    const feedback = await db.select({ id: styleFeedback.id, projectId: styleFeedback.projectId })
      .from(styleFeedback)
      .where(and(eq(styleFeedback.id, sourceRef), eq(styleFeedback.ownerId, ownerId)))
      .limit(1);
    if (feedback[0]) return { projectId: feedback[0].projectId };
    const block = await db.select({ id: outputBlocks.id, projectId: outputBlocks.projectId })
      .from(outputBlocks)
      .where(and(
        eq(outputBlocks.id, sourceRef),
        eq(outputBlocks.ownerId, ownerId),
        eq(outputBlocks.confirmedBy, ownerId),
      ))
      .limit(1);
    return block[0] ? { projectId: block[0].projectId } : null;
  }
  const source = await db.select({ id: knowledgeSources.id, projectId: knowledgeSources.projectId })
    .from(knowledgeSources)
    .where(and(eq(knowledgeSources.id, sourceRef), eq(knowledgeSources.ownerId, ownerId)))
    .limit(1);
  if (source[0]) return { projectId: source[0].projectId };
  const chunk = await db.select({ id: knowledgeChunks.id, projectId: knowledgeChunks.projectId })
    .from(knowledgeChunks)
    .where(and(eq(knowledgeChunks.id, sourceRef), eq(knowledgeChunks.ownerId, ownerId)))
    .limit(1);
  if (chunk[0]) return { projectId: chunk[0].projectId };
  const suggestion = await db.select({
    id: assetExtractionSuggestions.id,
    projectId: assetExtractionSuggestions.projectId,
  })
    .from(assetExtractionSuggestions)
    .where(and(
      eq(assetExtractionSuggestions.id, sourceRef),
      eq(assetExtractionSuggestions.ownerId, ownerId),
      eq(assetExtractionSuggestions.status, 'confirmed'),
    ))
    .limit(1);
  return suggestion[0] ? { projectId: suggestion[0].projectId } : null;
}

function projectMatches(eventProjectId: string | null, sourceProjectId: string | null, projectId?: string): boolean {
  if (sourceProjectId && projectId && sourceProjectId !== projectId) return false;
  if (eventProjectId && projectId && eventProjectId !== projectId) return false;
  return true;
}

export type CreateConfirmationEventInput = {
  ownerId: string;
  projectId?: string | null;
  eventType: string;
  sourceRef: string;
  actor: string;
  payloadHash?: string;
};

/** 创建事件时即校验来源；伪造 id、他人项目、已删除消息都不能留作凭据。 */
export async function createConfirmationEvent(input: CreateConfirmationEventInput): Promise<ConfirmationEventRow> {
  if (!isEventType(input.eventType)) throw new Error('不支持的确认事件类型');
  const actor = input.actor.trim();
  if (!actor) throw new Error('确认事件必须记录行为人');
  if (input.projectId && !isUuid(input.projectId)) throw new Error('项目编号格式不正确');
  const source = await probeSource(input.ownerId, input.eventType, input.sourceRef);
  if (!source) throw new Error('确认依据必须指向真实的消息、作者操作或导入记录');
  const eventProjectId = input.projectId === undefined ? source.projectId : input.projectId;
  if (!projectMatches(eventProjectId ?? null, source.projectId, eventProjectId ?? undefined)) {
    throw new Error('确认依据与项目归属不一致');
  }
  const rows = await db.insert(confirmationEvents).values({
    ownerId: input.ownerId,
    projectId: eventProjectId ?? null,
    eventType: input.eventType,
    sourceRef: input.sourceRef,
    actor,
    payloadHash: input.payloadHash ?? hashPayload(input.eventType, input.sourceRef, actor),
  }).returning();
  const created = rows[0];
  if (!created) throw new Error('确认事件写入失败');
  return created;
}

/** 使用确认凭据前再次校验：事件存在、归属一致、来源未被删除。 */
export async function verifyConfirmationEvent(
  ownerId: string,
  projectId: string,
  eventId: string,
): Promise<ConfirmationEventRow | null> {
  if (!isUuid(eventId)) return null;
  const rows = await db.select().from(confirmationEvents)
    .where(and(eq(confirmationEvents.id, eventId), eq(confirmationEvents.ownerId, ownerId)))
    .limit(1);
  const event = rows[0];
  if (!event || !projectMatches(event.projectId, null, projectId)) return null;
  if (!isEventType(event.eventType)) return null;
  const source = await probeSource(ownerId, event.eventType, event.sourceRef);
  if (!source || !projectMatches(event.projectId, source.projectId, projectId)) return null;
  return event;
}

/** 供 UI 选择的真实凭据候选：作者消息、已确认思想卡、导入资料，不带正文密文。 */
export async function listConfirmationCandidates(ownerId: string, projectId: string) {
  const [userMessages, confirmedCards, sources] = await Promise.all([
    db.select({ id: messages.id, content: messages.content, projectId: messages.projectId })
      .from(messages)
      .where(and(eq(messages.ownerId, ownerId), eq(messages.projectId, projectId), eq(messages.role, 'user')))
      .orderBy(desc(messages.createdAt))
      .limit(50),
    db.select({ id: ideaCards.id, content: ideaCards.content, projectId: ideaCards.projectId })
      .from(ideaCards)
      .where(and(
        eq(ideaCards.ownerId, ownerId),
        eq(ideaCards.projectId, projectId),
        eq(ideaCards.status, 'confirmed'),
      ))
      .orderBy(desc(ideaCards.createdAt))
      .limit(50),
    db.select({ id: knowledgeSources.id, name: knowledgeSources.name, projectId: knowledgeSources.projectId })
      .from(knowledgeSources)
      .where(and(
        eq(knowledgeSources.ownerId, ownerId),
        or(eq(knowledgeSources.projectId, projectId), isNull(knowledgeSources.projectId)),
      ))
      .orderBy(desc(knowledgeSources.createdAt))
      .limit(50),
  ]);
  return [
    ...userMessages.map((m) => ({
      eventType: 'message' as const, sourceRef: m.id, label: `作者消息：${m.content.slice(0, 60)}`,
    })),
    ...confirmedCards.map((c) => ({
      eventType: 'action' as const, sourceRef: c.id, label: `已确认思想卡：${c.content.slice(0, 60)}`,
    })),
    ...sources.map((s) => ({
      eventType: 'import' as const, sourceRef: s.id, label: `导入资料：${s.name.slice(0, 60)}`,
    })),
  ];
}

/** 项目内可见事件（含作者级空项目事件），用于展示确认依据。 */
export async function listConfirmationEvents(ownerId: string, projectId: string): Promise<ConfirmationEventRow[]> {
  return db.select().from(confirmationEvents)
    .where(and(
      eq(confirmationEvents.ownerId, ownerId),
      or(eq(confirmationEvents.projectId, projectId), isNull(confirmationEvents.projectId)),
    ))
    .orderBy(desc(confirmationEvents.createdAt))
    .limit(100);
}

/** 项目删除时找出可能被悬空的作者级事件来源，便于只清 source_ref 保留最小审计。 */
export async function confirmationSourceRefsInProjects(ownerId: string, projectIds: string[]): Promise<string[]> {
  if (projectIds.length === 0) return [];
  const [msgRows, cardRows, sourceRows, chunkRows, blockRows] = await Promise.all([
    db.select({ id: messages.id }).from(messages)
      .where(and(eq(messages.ownerId, ownerId), inArray(messages.projectId, projectIds))),
    db.select({ id: ideaCards.id }).from(ideaCards)
      .where(and(eq(ideaCards.ownerId, ownerId), inArray(ideaCards.projectId, projectIds))),
    db.select({ id: knowledgeSources.id }).from(knowledgeSources)
      .where(and(eq(knowledgeSources.ownerId, ownerId), inArray(knowledgeSources.projectId, projectIds))),
    db.select({ id: knowledgeChunks.id }).from(knowledgeChunks)
      .where(and(eq(knowledgeChunks.ownerId, ownerId), inArray(knowledgeChunks.projectId, projectIds))),
    db.select({ id: outputBlocks.id }).from(outputBlocks)
      .where(and(eq(outputBlocks.ownerId, ownerId), inArray(outputBlocks.projectId, projectIds))),
  ]);
  return [...msgRows, ...cardRows, ...sourceRows, ...chunkRows, ...blockRows].map((r) => r.id);
}
