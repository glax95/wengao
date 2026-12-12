import 'server-only';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  ideaCards,
  ideaRelations,
  knowledgeSources,
  projects,
  type IdeaCardRow,
  type IdeaRelationRow,
  type KnowledgeSourceFullRow,
} from '@/lib/db/schema';

/**
 * P10.4 长期个人知识上下文：同一作者跨项目检索已确认思想资产、知识源与关系。
 *
 * 纪律：只按 owner 取数；excluded 资产与未确认关系默认不进已确认集合；
 * 每条结果带来源项目与原文位置，可回溯；资料发布时间与落库时间分开，过期标 stale 不当当前事实。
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
  limit?: number | undefined;
};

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
  sourceTime: string | null;
  stale: boolean;
  syncStatus: string | null;
  createdAt: string;
};

const STALE_DAYS = 365;
const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
const staleBy = (time: Date | null): boolean => Boolean(time && Date.now() - time.getTime() > STALE_DAYS * 86400000);

/** 按 owner 与可选筛选条件搜索跨项目个人知识上下文，每条结果带来源项目与原文位置。 */
export async function searchPersonalKnowledge(
  ownerId: string,
  queryOptions: PersonalQuery = {},
): Promise<PersonalKnowledgeHit[]> {
  const limit = Math.max(1, Math.min(200, queryOptions.limit ?? 50));
  const [cards, relations, sources, ownedProjects] = await Promise.all([
    db.select().from(ideaCards).where(eq(ideaCards.ownerId, ownerId)),
    db.select().from(ideaRelations).where(eq(ideaRelations.ownerId, ownerId)),
    db.select().from(knowledgeSources).where(eq(knowledgeSources.ownerId, ownerId)),
    db.select({ id: projects.id, title: projects.title }).from(projects).where(eq(projects.ownerId, ownerId)),
  ]);
  const projectTitles = new Map(ownedProjects.map((p) => [p.id, p.title]));
  const cardById = new Map(cards.map((c) => [c.id, c]));
  const hits: PersonalKnowledgeHit[] = [];

  const visibleCard = (c: IdeaCardRow): boolean => {
    if (c.status === 'excluded' && !queryOptions.includeExcluded) return false;
    if (queryOptions.projectId && c.projectId !== queryOptions.projectId) return false;
    return true;
  };
  for (const c of cards.filter(visibleCard)) {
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
      sourceTime: null,
      stale: false,
      syncStatus: null,
      createdAt: iso(c.createdAt) ?? '',
    });
  }

  const visibleRelation = (r: IdeaRelationRow): boolean => {
    if (r.status !== 'confirmed') return false;
    if (queryOptions.projectId && r.projectId !== queryOptions.projectId) return false;
    return true;
  };
  for (const r of relations.filter(visibleRelation)) {
    const related = cardById.get(r.toIdeaId);
    if (!related) continue; // 悬空边不进长期上下文
    hits.push({
      id: r.id,
      kind: 'relation',
      projectId: r.projectId,
      projectTitle: projectTitles.get(r.projectId) ?? '已删除的项目',
      title: `关系：${r.relationType}`,
      source: r.source,
      sourceRef: `relation:${r.id}`,
      content: `${related.content}（与 ${r.reason || '已确认关系'} 相关）`,
      objectType: related.objectType,
      status: r.status,
      relationType: r.relationType,
      sourceTime: null,
      stale: false,
      syncStatus: null,
      createdAt: iso(r.createdAt) ?? '',
    });
  }

  for (const s of sources as KnowledgeSourceFullRow[]) {
    if (!s.enabled) continue;
    if (queryOptions.projectId && s.projectId && s.projectId !== queryOptions.projectId) continue;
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
      sourceTime: iso(s.sourceTime),
      stale: staleBy(s.sourceTime),
      syncStatus: s.syncStatus,
      createdAt: iso(s.createdAt) ?? '',
    });
  }

  const needle = queryOptions.query?.trim().toLowerCase() ?? '';
  const topic = queryOptions.topic?.trim().toLowerCase() ?? '';
  return hits
    .filter((h) => (needle ? `${h.content}${h.title}${h.sourceRef}`.toLowerCase().includes(needle) : true))
    .filter((h) => (topic ? `${h.content}${h.title}`.toLowerCase().includes(topic) : true))
    .filter((h) => (queryOptions.source ? h.source === queryOptions.source : true))
    .filter((h) => (queryOptions.objectType ? h.objectType === queryOptions.objectType : true))
    .filter((h) => (queryOptions.status ? h.status === queryOptions.status : true))
    .filter((h) => (queryOptions.relationType ? h.relationType === queryOptions.relationType : true))
    .filter((h) => (queryOptions.currentOnly ? !h.stale : true))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}
