import 'server-only';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  dailyEntryRelations, dailyEntries, topics, ideaCards, writingOutputs, knowledgeSources,
} from '@/lib/db/schema';

export class RelationAccessError extends Error {
  constructor(message = '关联不存在') {
    super(message);
    this.name = 'RelationAccessError';
  }
}

const RELATION_KINDS = ['topic', 'idea_card', 'writing_task', 'knowledge_source', 'daily_entry'] as const;
export type RelationKind = (typeof RELATION_KINDS)[number];

function isRelationKind(value: unknown): value is RelationKind {
  return typeof value === 'string' && (RELATION_KINDS as readonly string[]).includes(value);
}

/** 校验目标对象存在且属于同一 owner；不同表按 kind 分派，杜绝跨 owner 关联。 */
async function assertTargetOwned(ownerId: string, kind: RelationKind, targetId: string): Promise<boolean> {
  switch (kind) {
    case 'topic': {
      const [row] = await db.select({ id: topics.id }).from(topics)
        .where(and(eq(topics.id, targetId), eq(topics.ownerId, ownerId))).limit(1);
      return Boolean(row);
    }
    case 'idea_card': {
      const [row] = await db.select({ id: ideaCards.id }).from(ideaCards)
        .where(and(eq(ideaCards.id, targetId), eq(ideaCards.ownerId, ownerId))).limit(1);
      return Boolean(row);
    }
    case 'writing_task': {
      const [row] = await db.select({ id: writingOutputs.id }).from(writingOutputs)
        .where(and(eq(writingOutputs.id, targetId), eq(writingOutputs.ownerId, ownerId))).limit(1);
      return Boolean(row);
    }
    case 'knowledge_source': {
      const [row] = await db.select({ id: knowledgeSources.id }).from(knowledgeSources)
        .where(and(eq(knowledgeSources.id, targetId), eq(knowledgeSources.ownerId, ownerId))).limit(1);
      return Boolean(row);
    }
    case 'daily_entry': {
      const [row] = await db.select({ id: dailyEntries.id }).from(dailyEntries)
        .where(and(eq(dailyEntries.id, targetId), eq(dailyEntries.ownerId, ownerId))).limit(1);
      return Boolean(row);
    }
    default:
      return false;
  }
}

/** 建立关联：两端都必须属于 owner；重复关联幂等返回既有行。 */
export async function addEntryRelation(
  ownerId: string,
  entryId: string,
  targetKind: unknown,
  targetId: string,
  relationNote = '',
) {
  if (!isRelationKind(targetKind)) throw new RelationAccessError('关联类型不合法');
  const [entry] = await db.select({ id: dailyEntries.id }).from(dailyEntries)
    .where(and(eq(dailyEntries.id, entryId), eq(dailyEntries.ownerId, ownerId))).limit(1);
  if (!entry) throw new RelationAccessError('找不到这条记录');
  if (!(await assertTargetOwned(ownerId, targetKind, targetId))) {
    throw new RelationAccessError('关联对象不存在或不属于当前作者');
  }

  const [existing] = await db.select().from(dailyEntryRelations)
    .where(and(
      eq(dailyEntryRelations.ownerId, ownerId),
      eq(dailyEntryRelations.entryId, entryId),
      eq(dailyEntryRelations.targetKind, targetKind),
      eq(dailyEntryRelations.targetId, targetId),
    )).limit(1);
  if (existing) return existing;

  const [created] = await db.insert(dailyEntryRelations).values({
    ownerId, entryId, targetKind, targetId, relationNote,
  }).returning();
  if (!created) throw new RelationAccessError('建立关联失败');
  return created;
}

/** 解除关联只删关联行，不碰两端对象。 */
export async function removeEntryRelation(ownerId: string, relationId: string): Promise<void> {
  const [deleted] = await db.delete(dailyEntryRelations)
    .where(and(eq(dailyEntryRelations.id, relationId), eq(dailyEntryRelations.ownerId, ownerId)))
    .returning({ id: dailyEntryRelations.id });
  if (!deleted) throw new RelationAccessError();
}

/** 列出某条记录的全部关联（owner 隔离）。 */
export async function listEntryRelations(ownerId: string, entryId: string) {
  return db.select().from(dailyEntryRelations)
    .where(and(eq(dailyEntryRelations.ownerId, ownerId), eq(dailyEntryRelations.entryId, entryId)));
}
