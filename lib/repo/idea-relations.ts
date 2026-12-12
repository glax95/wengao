import 'server-only';
import { and, eq, inArray, or } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  confirmationEvents,
  ideaCards,
  ideaRelations,
  relationEndpoints,
  type ConfirmationEventRow,
  type IdeaRelationRow,
  type RelationEndpointRow,
} from '@/lib/db/schema';
import { isRelationType, type RelationType } from '@/lib/agent/relation-types';
import { assertOwnsProject } from '@/lib/repo/writing';
import { isUuid, verifyConfirmationEvent } from './confirmation-events';
import {
  deleteRelationEndpointsForRelations,
  findRelationIdsByTargetProjects,
  findRelationIdsByTargets,
  listRelationEndpoints,
  upsertRelationEndpoints,
  type EndpointInput,
} from './relation-endpoints';

/**
 * P10.1/P11.4a 思想关系仓储：所有读写带 owner 隔离，两端对象必须同 owner；
 * AI 建议默认 pending，作者确认必须给出真实消息/操作事件；删除按端点双向清边。
 */

async function assertIdeasOwned(ownerId: string, ids: string[]): Promise<void> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return;
  const rows = await db
    .select({ id: ideaCards.id, ownerId: ideaCards.ownerId })
    .from(ideaCards)
    .where(inArray(ideaCards.id, unique));
  if (rows.length !== unique.length) throw new Error('思想对象不存在');
  if (rows.some((row) => row.ownerId !== ownerId)) throw new Error('思想对象不属于你');
}

function checkedType(value: string): RelationType {
  if (!isRelationType(value)) throw new Error('不支持的关系类型');
  return value;
}

function checkedSemantic(value: string | undefined): string {
  if (!value) return 'general';
  if (!['argument', 'structure', 'source', 'general'].includes(value)) throw new Error('不支持的关系语义');
  return value;
}

export type AddRelationInput = {
  ownerId: string;
  projectId: string;
  fromIdeaId: string;
  toIdeaId: string;
  relationType: string;
  source: 'user' | 'ai';
  reason?: string | undefined;
  confirmedRef?: string | undefined;
  turnId?: string | undefined;
  relationSemantic?: string | undefined;
  originProjectId?: string | undefined;
  fromEndpoint?: EndpointInput | undefined;
  toEndpoint?: EndpointInput | undefined;
};

function assertEndpointKinds(relationType: RelationType, endpoints: Array<EndpointInput | undefined>): void {
  if (relationType === 'sourced_from') return;
  for (const endpoint of endpoints) {
    if (endpoint && endpoint.targetKind !== 'idea_card') {
      throw new Error('只有 sourced_from 可以指向非思想卡目标');
    }
  }
}

/** 新增关系；重复边幂等返回 null。新关系由迁移触发器补齐默认思想卡端点。 */
export async function addIdeaRelation(input: AddRelationInput): Promise<IdeaRelationRow | null> {
  const relationType = checkedType(input.relationType);
  // sourced_from 指向非思想卡时，to_idea_id 只是锚点，可以复用起点卡；真实终点看 toEndpoint。
  if (input.fromIdeaId === input.toIdeaId && !input.toEndpoint) {
    throw new Error('关系两端不能是同一张思想卡');
  }
  assertEndpointKinds(relationType, [input.fromEndpoint, input.toEndpoint]);
  await assertIdeasOwned(input.ownerId, [input.fromIdeaId, input.toIdeaId]);
  const status = input.source === 'user' ? 'confirmed' : 'pending';
  if (input.source === 'ai' && input.confirmedRef) throw new Error('AI 建议不能自带作者确认凭据');
  const rows = await db.insert(ideaRelations).values({
    ownerId: input.ownerId,
    projectId: input.projectId,
    fromIdeaId: input.fromIdeaId,
    toIdeaId: input.toIdeaId,
    relationType,
    relationSemantic: checkedSemantic(input.relationSemantic),
    originProjectId: input.originProjectId ?? null,
    source: input.source,
    status,
    reason: input.reason ?? '',
    confirmedRef: input.confirmedRef ?? '',
    turnId: input.turnId ?? null,
  }).onConflictDoNothing().returning();
  const created = rows[0];
  if (!created) return null;
  await upsertRelationEndpoints(input.ownerId, input.projectId, created.id, {
    from: input.fromEndpoint,
    to: input.toEndpoint,
  });
  return db.select().from(ideaRelations).where(eq(ideaRelations.id, created.id)).limit(1).then((r) => r[0] ?? null);
}

/**
 * 作者确认 AI 建议：UUID 凭据必须是有效 confirmation_events.id；
 * 历史自由文本凭据仅为 P10 旧调用兼容，新入口一律走事件 id。只能从 pending 迁移一次。
 */
export async function confirmIdeaRelation(
  ownerId: string,
  relationId: string,
  confirmedRef: string,
): Promise<IdeaRelationRow | null> {
  if (!confirmedRef) throw new Error('确认关系必须指向作者的原话或操作');
  const [relation] = await db.select()
    .from(ideaRelations)
    .where(and(eq(ideaRelations.id, relationId), eq(ideaRelations.ownerId, ownerId)))
    .limit(1);
  if (!relation) return null;
  if (isUuid(confirmedRef)) {
    const event = await verifyConfirmationEvent(ownerId, relation.projectId, confirmedRef);
    if (!event) throw new Error('确认凭据必须是有效的作者消息或操作事件');
  }
  const rows = await db.update(ideaRelations)
    .set({ status: 'confirmed', confirmedRef, updatedAt: new Date() })
    .where(and(
      eq(ideaRelations.id, relationId),
      eq(ideaRelations.ownerId, ownerId),
      eq(ideaRelations.status, 'pending'),
    ))
    .returning();
  return rows[0] ?? null;
}

/** API/UI 专用：强制事件 id，杜绝把任意字符串伪装成确认凭据。 */
export async function confirmIdeaRelationWithEvent(
  ownerId: string,
  relationId: string,
  eventId: string,
): Promise<IdeaRelationRow | null> {
  if (!isUuid(eventId)) throw new Error('确认凭据必须是真实事件编号');
  return confirmIdeaRelation(ownerId, relationId, eventId);
}

/** 作者排除 AI 建议：必须给原因；pending → excluded，已确认不可改。 */
export async function rejectIdeaRelation(
  ownerId: string,
  relationId: string,
  reason: string,
): Promise<IdeaRelationRow | null> {
  if (!reason.trim()) throw new Error('排除关系必须给原因');
  const rows = await db.update(ideaRelations)
    .set({ status: 'excluded', reason: reason.slice(0, 500), updatedAt: new Date() })
    .where(and(
      eq(ideaRelations.id, relationId),
      eq(ideaRelations.ownerId, ownerId),
      eq(ideaRelations.status, 'pending'),
    ))
    .returning();
  return rows[0] ?? null;
}

export type RelationQuery = {
  projectId?: string;
  ideaId?: string;
  relationType?: string;
  status?: string;
};

/** 按 owner 过滤查询关系；指定 ideaId 时先验证该卡属于 owner，不泄露他人网络。 */
export async function listIdeaRelations(ownerId: string, query: RelationQuery = {}): Promise<IdeaRelationRow[]> {
  if (query.ideaId) await assertIdeasOwned(ownerId, [query.ideaId]);
  if (query.projectId && !(await assertOwnsProject(ownerId, query.projectId))) throw new Error('找不到这本稿子');
  if (query.relationType) checkedType(query.relationType);
  const filters = [eq(ideaRelations.ownerId, ownerId)];
  if (query.projectId) filters.push(eq(ideaRelations.projectId, query.projectId));
  if (query.ideaId) filters.push(or(
    eq(ideaRelations.fromIdeaId, query.ideaId),
    eq(ideaRelations.toIdeaId, query.ideaId),
  )!);
  if (query.relationType) filters.push(eq(ideaRelations.relationType, query.relationType));
  if (query.status) filters.push(eq(ideaRelations.status, query.status));
  return db.select().from(ideaRelations).where(and(...filters));
}

export type ConfirmationBasis = {
  eventId: string;
  eventType: string;
  sourceRef: string;
  actor: string;
};

export type RelationView = IdeaRelationRow & {
  relatedContent: string;
  relatedObjectType: string | null;
  direction: 'from' | 'to';
  fromEndpoints: RelationEndpointRow[];
  toEndpoints: RelationEndpointRow[];
  confirmationBasis: ConfirmationBasis | null;
};

/** 带两端端点、方向与确认依据的关系视图；供 UI 与 Agent 上下文共用。 */
export async function listRelationViews(ownerId: string, query: RelationQuery = {}): Promise<RelationView[]> {
  const rows = await listIdeaRelations(ownerId, query);
  if (rows.length === 0) return [];
  const endpoints = await listRelationEndpoints(ownerId, rows.map((r) => r.id));
  const refIds = [...new Set(rows.map((r) => r.confirmedRef).filter(isUuid))];
  const events: ConfirmationEventRow[] = refIds.length > 0
    ? await db.select().from(confirmationEvents).where(and(
      eq(confirmationEvents.ownerId, ownerId),
      inArray(confirmationEvents.id, refIds),
    ))
    : [];
  const byEvent = new Map(events.map((e) => [e.id, e]));
  const otherIds = [...new Set(rows.map((r) => (
    query.ideaId && r.toIdeaId === query.ideaId ? r.fromIdeaId : r.toIdeaId
  )))];
  const cards = otherIds.length > 0
    ? await db.select({
      id: ideaCards.id,
      content: ideaCards.content,
      objectType: ideaCards.objectType,
    }).from(ideaCards).where(and(
      eq(ideaCards.ownerId, ownerId),
      inArray(ideaCards.id, otherIds),
    ))
    : [];
  const cardById = new Map(cards.map((c) => [c.id, c]));
  return rows.map((row) => {
    const all = endpoints.get(row.id) ?? [];
    const otherId = query.ideaId ? r2Other(row, query.ideaId) : row.toIdeaId;
    const other = cardById.get(otherId);
    const event = byEvent.get(row.confirmedRef);
    return {
      ...row,
      relatedContent: other?.content ?? '',
      relatedObjectType: other?.objectType ?? null,
      direction: query.ideaId && row.toIdeaId === query.ideaId ? 'to' : 'from',
      fromEndpoints: all.filter((e) => e.side === 'from'),
      toEndpoints: all.filter((e) => e.side === 'to'),
      confirmationBasis: event ? {
        eventId: event.id,
        eventType: event.eventType,
        sourceRef: event.sourceRef,
        actor: event.actor,
      } : null,
    };
  });
}

function r2Other(row: IdeaRelationRow, ideaId: string): string {
  return row.fromIdeaId === ideaId ? row.toIdeaId : row.fromIdeaId;
}

/** 查某个观点的关系网络，带上另一端思想卡原文与两端端点。 */
export async function queryIdeaNetwork(
  ownerId: string,
  ideaId: string,
  query: RelationQuery = {},
): Promise<RelationView[]> {
  await assertIdeasOwned(ownerId, [ideaId]);
  return listRelationViews(ownerId, { ...query, ideaId });
}

/** 删除思想对象时按端点双向清理关联边（含跨项目），并删除端点行。 */
export async function deleteIdeaRelationsFor(ownerId: string, ideaIds: string[]): Promise<number> {
  if (ideaIds.length === 0) return 0;
  const byEndpoint = await findRelationIdsByTargets(
    ownerId,
    ideaIds.map((id) => ({ targetKind: 'idea_card', targetId: id })),
  );
  const legacy = await db.select({ id: ideaRelations.id })
    .from(ideaRelations)
    .where(and(
      eq(ideaRelations.ownerId, ownerId),
      or(inArray(ideaRelations.fromIdeaId, ideaIds), inArray(ideaRelations.toIdeaId, ideaIds))!,
    ));
  const ids = [...new Set([...byEndpoint, ...legacy.map((r) => r.id)])];
  if (ids.length === 0) return 0;
  return db.transaction(async (tx) => {
    await tx.delete(relationEndpoints).where(inArray(relationEndpoints.relationId, ids));
    const rows = await tx.delete(ideaRelations)
      .where(and(eq(ideaRelations.ownerId, ownerId), inArray(ideaRelations.id, ids)))
      .returning({ id: ideaRelations.id });
    return rows.length;
  });
}

/** 项目删除专用：按端点反查并清理所有相关关系，返回删除条数。 */
export async function deleteIdeaRelationsForProject(ownerId: string, projectIds: string[]): Promise<number> {
  if (projectIds.length === 0) return 0;
  const byColumns = await db.select({ id: ideaRelations.id })
    .from(ideaRelations)
    .where(and(eq(ideaRelations.ownerId, ownerId), or(
      inArray(ideaRelations.projectId, projectIds),
      inArray(ideaRelations.originProjectId, projectIds),
    )!));
  const byEndpoints = await findRelationIdsByTargetProjects(ownerId, projectIds);
  const ids = [...new Set(byColumns.map((r) => r.id).concat(byEndpoints))];
  if (ids.length === 0) return 0;
  await deleteRelationEndpointsForRelations(ownerId, ids);
  const rows = await db.delete(ideaRelations)
    .where(and(eq(ideaRelations.ownerId, ownerId), inArray(ideaRelations.id, ids)))
    .returning({ id: ideaRelations.id });
  return rows.length;
}

/** 删除项目作用域的全部端点行，返回条数。 */
export async function deleteRelationEndpointsForProject(ownerId: string, projectIds: string[]): Promise<number> {
  if (projectIds.length === 0) return 0;
  const rows = await db.delete(relationEndpoints)
    .where(and(
      eq(relationEndpoints.ownerId, ownerId),
      or(
        inArray(relationEndpoints.projectId, projectIds),
        inArray(relationEndpoints.targetProjectId, projectIds),
      )!,
    ))
    .returning({ id: relationEndpoints.id });
  return rows.length;
}
