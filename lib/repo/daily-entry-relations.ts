import 'server-only';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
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

/**
 * P13.8.6 §7.2.5 关系语义：不再统一用泛化的 related。
 * - source_of     该记录是目标的来源/素材
 * - developed_into 该记录发展为该选题
 * - cited_by      该记录被该作品引用
 * - related       仅表示相关（默认，用于无更精确语义时）
 */
const RELATION_SEMANTICS = ['source_of', 'developed_into', 'cited_by', 'related'] as const;
export type RelationSemantic = (typeof RELATION_SEMANTICS)[number];

export const RELATION_SEMANTIC_LABELS: Record<RelationSemantic, string> = {
  source_of: '来源',
  developed_into: '发展为选题',
  cited_by: '被作品引用',
  related: '相关',
};

/** UUID 严格格式校验：不合法直接拒绝，不让非法 ID 打到数据库变成 500。 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

function isRelationKind(value: unknown): value is RelationKind {
  return typeof value === 'string' && (RELATION_KINDS as readonly string[]).includes(value);
}

function isRelationSemantic(value: unknown): value is RelationSemantic {
  return typeof value === 'string' && (RELATION_SEMANTICS as readonly string[]).includes(value);
}

/**
 * 校验目标对象存在且属于同一 owner，并返回可展示的标题/状态。
 * 只返回存在且未删除/未归档的对象；不适用的状态按「不可关联」处理。
 */
async function describeTarget(
  ownerId: string,
  kind: RelationKind,
  targetId: string,
): Promise<{ title: string; status: string } | null> {
  switch (kind) {
    case 'topic': {
      const [row] = await db.select({ title: topics.title, rawInput: topics.rawInput, status: topics.status })
        .from(topics)
        .where(and(eq(topics.id, targetId), eq(topics.ownerId, ownerId), isNull(topics.archivedAt)))
        .limit(1);
      return row ? { title: row.title || row.rawInput.slice(0, 40), status: row.status } : null;
    }
    case 'idea_card': {
      const [row] = await db.select({ tag: ideaCards.tag, content: ideaCards.content, status: ideaCards.status })
        .from(ideaCards)
        .where(and(eq(ideaCards.id, targetId), eq(ideaCards.ownerId, ownerId)))
        .limit(1);
      return row ? { title: row.tag || row.content.slice(0, 40), status: row.status } : null;
    }
    case 'writing_task': {
      const [row] = await db.select({ title: writingOutputs.title, status: writingOutputs.workflowStatus })
        .from(writingOutputs)
        .where(and(eq(writingOutputs.id, targetId), eq(writingOutputs.ownerId, ownerId), isNull(writingOutputs.archivedAt)))
        .limit(1);
      return row ? { title: row.title, status: row.status } : null;
    }
    case 'knowledge_source': {
      const [row] = await db.select({ name: knowledgeSources.name, syncStatus: knowledgeSources.syncStatus })
        .from(knowledgeSources)
        .where(and(eq(knowledgeSources.id, targetId), eq(knowledgeSources.ownerId, ownerId)))
        .limit(1);
      return row ? { title: row.name, status: row.syncStatus } : null;
    }
    case 'daily_entry': {
      const [row] = await db.select({ text: dailyEntries.currentText, status: sql<string>`'active'` })
        .from(dailyEntries)
        .where(and(eq(dailyEntries.id, targetId), eq(dailyEntries.ownerId, ownerId), isNull(dailyEntries.deletedAt)))
        .limit(1);
      return row ? { title: row.text.slice(0, 40), status: row.status } : null;
    }
    default:
      return null;
  }
}

/**
 * 建立关联：两端都必须属于 owner 且处于可关联状态。
 * P13.8.6 §7.3：源记录必须未被软删除——软删除后不再允许新增关联。
 */
export async function addEntryRelation(
  ownerId: string,
  entryId: string,
  targetKind: unknown,
  targetId: string,
  relationNote = '',
  semantic: unknown = 'related',
) {
  if (!isUuid(entryId)) throw new RelationAccessError('记录标识格式不合法');
  if (!isRelationKind(targetKind)) throw new RelationAccessError('关联类型不合法');
  if (!isUuid(targetId)) throw new RelationAccessError('关联对象标识格式不合法');
  const semanticValue: RelationSemantic = isRelationSemantic(semantic) ? semantic : 'related';
  if (entryId === targetId) throw new RelationAccessError('不能关联到记录自身');

  const [entry] = await db.select({ id: dailyEntries.id }).from(dailyEntries)
    .where(and(eq(dailyEntries.id, entryId), eq(dailyEntries.ownerId, ownerId), isNull(dailyEntries.deletedAt)))
    .limit(1);
  if (!entry) throw new RelationAccessError('找不到这条记录，或它已被删除');

  if (!(await describeTarget(ownerId, targetKind, targetId))) {
    throw new RelationAccessError('关联对象不存在、已归档或不属于当前作者');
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
    ownerId, entryId, targetKind, targetId,
    relationNote: relationNote.slice(0, 500),
    semantic: semanticValue,
  }).returning();
  if (!created) throw new RelationAccessError('建立关联失败');
  return created;
}

/** 解除关联只删关联行，不碰两端对象。 */
export async function removeEntryRelation(ownerId: string, relationId: string): Promise<void> {
  if (!isUuid(relationId)) throw new RelationAccessError('关联标识格式不合法');
  const [deleted] = await db.delete(dailyEntryRelations)
    .where(and(eq(dailyEntryRelations.id, relationId), eq(dailyEntryRelations.ownerId, ownerId)))
    .returning({ id: dailyEntryRelations.id });
  if (!deleted) throw new RelationAccessError();
}

export type EntryRelationView = {
  id: string;
  targetKind: RelationKind;
  targetId: string;
  relationNote: string;
  semantic: RelationSemantic;
  semanticLabel: string;
  /** 目标对象标题；目标已删除/归档时为 null，界面据此显示「来源不可用」 */
  targetTitle: string | null;
  targetStatus: string | null;
  available: boolean;
};

/**
 * 列出某条记录的关联（owner 隔离），并补齐可读标题与可用性。
 * P13.8.6 §7.2.3：不只显示 UUID；§7.3：目标不可用时如实标注，不伪装仍可访问。
 */
export async function listEntryRelations(ownerId: string, entryId: string): Promise<EntryRelationView[]> {
  if (!isUuid(entryId)) throw new RelationAccessError('记录标识格式不合法');
  const rows = await db.select().from(dailyEntryRelations)
    .where(and(eq(dailyEntryRelations.ownerId, ownerId), eq(dailyEntryRelations.entryId, entryId)))
    .orderBy(desc(dailyEntryRelations.createdAt));

  return Promise.all(rows.map(async (row) => {
    const kind = isRelationKind(row.targetKind) ? row.targetKind : 'topic';
    const semantic = isRelationSemantic(row.semantic) ? row.semantic : 'related';
    const target = await describeTarget(ownerId, kind, row.targetId);
    return {
      id: row.id,
      targetKind: kind,
      targetId: row.targetId,
      relationNote: row.relationNote,
      semantic,
      semanticLabel: RELATION_SEMANTIC_LABELS[semantic],
      targetTitle: target?.title ?? null,
      targetStatus: target?.status ?? null,
      available: target !== null,
    };
  }));
}

/**
 * 可供关联的目标搜索（P13.8.6 §7.2.2）：按类型在 owner 范围内按关键词查找。
 * 只返回可关联的对象，界面上直接展示标题而不是 UUID。
 */
export async function searchRelationTargets(
  ownerId: string,
  kind: RelationKind,
  keyword: string,
  limit = 10,
): Promise<Array<{ id: string; title: string; status: string }>> {
  const needle = `%${keyword.trim().slice(0, 60)}%`;
  const max = Math.min(Math.max(limit, 1), 20);
  switch (kind) {
    case 'topic': {
      const rows = await db.select({ id: topics.id, title: topics.title, rawInput: topics.rawInput, status: topics.status })
        .from(topics)
        .where(and(
          eq(topics.ownerId, ownerId), isNull(topics.archivedAt),
          sql`(${topics.title} ILIKE ${needle} OR ${topics.rawInput} ILIKE ${needle})`,
        ))
        .orderBy(desc(topics.updatedAt)).limit(max);
      return rows.map((r) => ({ id: r.id, title: r.title || r.rawInput.slice(0, 40), status: r.status }));
    }
    case 'idea_card': {
      const rows = await db.select({ id: ideaCards.id, tag: ideaCards.tag, content: ideaCards.content, status: ideaCards.status })
        .from(ideaCards)
        .where(and(eq(ideaCards.ownerId, ownerId), sql`(${ideaCards.tag} ILIKE ${needle} OR ${ideaCards.content} ILIKE ${needle})`))
        .orderBy(desc(ideaCards.createdAt)).limit(max);
      return rows.map((r) => ({ id: r.id, title: r.tag || r.content.slice(0, 40), status: r.status }));
    }
    case 'writing_task': {
      const rows = await db.select({ id: writingOutputs.id, title: writingOutputs.title, status: writingOutputs.workflowStatus })
        .from(writingOutputs)
        .where(and(eq(writingOutputs.ownerId, ownerId), isNull(writingOutputs.archivedAt), sql`${writingOutputs.title} ILIKE ${needle}`))
        .orderBy(desc(writingOutputs.updatedAt)).limit(max);
      return rows.map((r) => ({ id: r.id, title: r.title, status: r.status }));
    }
    case 'knowledge_source': {
      const rows = await db.select({ id: knowledgeSources.id, name: knowledgeSources.name })
        .from(knowledgeSources)
        .where(and(eq(knowledgeSources.ownerId, ownerId), sql`${knowledgeSources.name} ILIKE ${needle}`))
        .limit(max);
      return rows.map((r) => ({ id: r.id, title: r.name, status: 'active' }));
    }
    case 'daily_entry': {
      const rows = await db.select({ id: dailyEntries.id, text: dailyEntries.currentText })
        .from(dailyEntries)
        .where(and(
          eq(dailyEntries.ownerId, ownerId), isNull(dailyEntries.deletedAt),
          sql`${dailyEntries.currentText} ILIKE ${needle}`,
        ))
        .orderBy(desc(dailyEntries.localDate)).limit(max);
      return rows.map((r) => ({ id: r.id, title: r.text.slice(0, 40), status: 'active' }));
    }
    default:
      return [];
  }
}
