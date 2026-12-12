import 'server-only';
import { and, eq, inArray, or } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { ideaCards, ideaRelations, type IdeaRelationRow } from '@/lib/db/schema';
import { isRelationType, type RelationType } from '@/lib/agent/relation-types';

/**
 * P10.1 思想关系仓储。所有读写带 owner 隔离，两端思想卡必须同 owner；
 * AI 建议关系默认 pending，只有作者确认并给出凭据才进入 confirmed。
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

export type AddRelationInput = {
  ownerId: string;
  projectId: string;
  fromIdeaId: string;
  toIdeaId: string;
  relationType: string;
  source: 'user' | 'ai';
  reason?: string;
  confirmedRef?: string;
  turnId?: string;
};

/** 新增关系；重复边幂等返回 null。AI 建议不能直接写 confirmed（缺作者凭据）。 */
export async function addIdeaRelation(input: AddRelationInput): Promise<IdeaRelationRow | null> {
  const relationType = checkedType(input.relationType);
  if (input.fromIdeaId === input.toIdeaId) throw new Error('关系两端不能是同一张思想卡');
  await assertIdeasOwned(input.ownerId, [input.fromIdeaId, input.toIdeaId]);
  const status = input.source === 'user' ? 'confirmed' : 'pending';
  if (input.source === 'ai' && input.confirmedRef) throw new Error('AI 建议不能自带作者确认凭据');
  const rows = await db.insert(ideaRelations).values({
    ownerId: input.ownerId,
    projectId: input.projectId,
    fromIdeaId: input.fromIdeaId,
    toIdeaId: input.toIdeaId,
    relationType,
    source: input.source,
    status,
    reason: input.reason ?? '',
    confirmedRef: input.confirmedRef ?? '',
    turnId: input.turnId ?? null,
  }).onConflictDoNothing().returning();
  return rows[0] ?? null;
}

/** 作者确认 AI 建议：必须给出确认凭据（消息 id），且只能从 pending 迁移。 */
export async function confirmIdeaRelation(
  ownerId: string,
  relationId: string,
  confirmedRef: string,
): Promise<IdeaRelationRow | null> {
  if (!confirmedRef) throw new Error('确认关系必须指向作者的原话或操作');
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

export type RelationView = IdeaRelationRow & {
  relatedContent: string;
  relatedObjectType: string | null;
};

/** 查某个观点的关系网络，带上另一端思想卡的原文，供作者逐条核对来源。 */
export async function queryIdeaNetwork(
  ownerId: string,
  ideaId: string,
  query: RelationQuery = {},
): Promise<RelationView[]> {
  await assertIdeasOwned(ownerId, [ideaId]);
  const rows = await listIdeaRelations(ownerId, { ...query, ideaId });
  const otherIds = [...new Set(rows.map((r) => (r.fromIdeaId === ideaId ? r.toIdeaId : r.fromIdeaId)))];
  if (otherIds.length === 0) return [];
  const cards = await db
    .select({ id: ideaCards.id, content: ideaCards.content, objectType: ideaCards.objectType })
    .from(ideaCards)
    .where(and(eq(ideaCards.ownerId, ownerId), inArray(ideaCards.id, otherIds)));
  const byId = new Map(cards.map((c) => [c.id, c]));
  return rows.map((row) => {
    const other = byId.get(row.fromIdeaId === ideaId ? row.toIdeaId : row.fromIdeaId);
    return {
      ...row,
      relatedContent: other?.content ?? '',
      relatedObjectType: other?.objectType ?? null,
    };
  });
}

/** 删除思想对象时清理关联边；两端任一命中即删，返回删除条数。 */
export async function deleteIdeaRelationsFor(ownerId: string, ideaIds: string[]): Promise<number> {
  if (ideaIds.length === 0) return 0;
  const rows = await db.delete(ideaRelations).where(and(
    eq(ideaRelations.ownerId, ownerId),
    or(inArray(ideaRelations.fromIdeaId, ideaIds), inArray(ideaRelations.toIdeaId, ideaIds))!,
  )).returning({ id: ideaRelations.id });
  return rows.length;
}
