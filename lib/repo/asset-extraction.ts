import 'server-only';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  assetExtractionSuggestions,
  ideaCards,
  type AssetExtractionSuggestionRow,
} from '@/lib/db/schema';
import { assertOwnsProject } from '@/lib/repo/writing';
import { EXTRACT_OBJECT_TYPES, type ExtractionCandidate } from '@/lib/knowledge/extract';

/**
 * P10.2 知识反向沉淀仓储：候选是建议，不是资产；作者确认/修改才写 idea_cards。
 * 每条资产保留章节与 offset 的原文位置，可回溯到写它的那一稿。
 */

async function requireProject(ownerId: string, projectId: string): Promise<void> {
  if (!await assertOwnsProject(ownerId, projectId)) throw new Error('找不到这本稿子');
}

export type SaveExtractionInput = {
  ownerId: string;
  projectId: string;
  chapterId: string;
  chapterTitle: string;
  /** 服务端用真实正文校验 quote 定位，拒绝伪造片段 */
  chapterBody: string;
  candidates: ExtractionCandidate[];
  turnId?: string;
};

/** 保存抽取候选；dedupe_key 冲突跳过，重复运行不产生重复候选。 */
export async function saveExtractionCandidates(input: SaveExtractionInput): Promise<number> {
  await requireProject(input.ownerId, input.projectId);
  let saved = 0;
  for (const c of input.candidates) {
    if (!EXTRACT_OBJECT_TYPES.includes(c.objectType)) continue;
    if (!input.chapterBody.includes(c.quote)) continue;
    const rows = await db.insert(assetExtractionSuggestions).values({
      ownerId: input.ownerId,
      projectId: input.projectId,
      chapterId: input.chapterId,
      quote: c.quote,
      segmentOffset: c.offset,
      segmentLength: c.length,
      objectType: c.objectType,
      content: c.content,
      category: c.category,
      dedupeKey: c.dedupeKey,
      status: 'pending',
      reason: '',
      sourceChapterTitle: input.chapterTitle,
      turnId: input.turnId ?? null,
    }).onConflictDoNothing().returning({ id: assetExtractionSuggestions.id });
    if (rows.length > 0) saved += 1;
  }
  return saved;
}

/** 按 owner+project 读取抽取候选，可按状态过滤；跨 owner 项目拒绝访问。 */
export async function listExtractionCandidates(
  ownerId: string,
  projectId: string,
  status?: string,
): Promise<AssetExtractionSuggestionRow[]> {
  await requireProject(ownerId, projectId);
  const filters = [
    eq(assetExtractionSuggestions.ownerId, ownerId),
    eq(assetExtractionSuggestions.projectId, projectId),
  ];
  if (status) filters.push(eq(assetExtractionSuggestions.status, status));
  return db.select().from(assetExtractionSuggestions).where(and(...filters));
}

export type ExtractionDecisionInput = {
  ownerId: string;
  candidateId: string;
  decision: 'confirmed' | 'rejected' | 'modified';
  /** 修改后的正文（作者亲自改，不是 AI 改写） */
  content?: string;
  /** 拒绝/修改原因，必须给出 */
  reason?: string;
};

/** 作者处置候选：确认/修改落思想资产，拒绝只留原因；已处置不可再改。 */
export async function decideExtractionCandidate(
  input: ExtractionDecisionInput,
): Promise<{ cardId: string } | null> {
  const [row] = await db.select().from(assetExtractionSuggestions)
    .where(and(
      eq(assetExtractionSuggestions.id, input.candidateId),
      eq(assetExtractionSuggestions.ownerId, input.ownerId),
    ))
    .limit(1);
  if (!row || row.status !== 'pending') return null;
  if (input.decision === 'rejected') {
    if (!input.reason?.trim()) throw new Error('拒绝抽取建议必须给原因');
    await db.update(assetExtractionSuggestions)
      .set({ status: 'rejected', reason: input.reason.slice(0, 500), updatedAt: new Date() })
      .where(eq(assetExtractionSuggestions.id, row.id));
    return null;
  }
  const content = input.decision === 'modified' ? (input.content ?? '').trim() : row.content.trim();
  if (!content) throw new Error('确认或修改后内容不能为空');
  if (!row.quote && input.decision === 'modified' && !input.reason?.trim()) {
    throw new Error('修改抽取建议必须说明依据');
  }
  if (input.decision === 'modified' && !input.reason?.trim()) throw new Error('修改抽取建议必须说明依据');

  return db.transaction(async (tx) => {
    const [card] = await tx.insert(ideaCards).values({
      projectId: row.projectId,
      ownerId: input.ownerId,
      tag: row.objectType,
      content,
      source: 'user',
      sourceRef: `chapter:${row.chapterId}@${row.segmentOffset ?? 0}`,
      supports: row.category,
      counter: '',
      objectType: row.objectType,
      status: 'confirmed',
      confirmedRef: `extract:${row.id}`,
      turnId: row.turnId,
    }).returning({ id: ideaCards.id });
    if (!card) throw new Error('沉淀思想资产失败');
    await tx.update(assetExtractionSuggestions)
      .set({
        status: input.decision,
        reason: input.reason ?? '',
        content,
        updatedAt: new Date(),
      })
      .where(eq(assetExtractionSuggestions.id, row.id));
    return { cardId: card.id };
  });
}

/** 删除项目/章节后清理候选，防止旧建议复活。 */
export async function deleteExtractionForProject(ownerId: string, projectId: string): Promise<number> {
  const rows = await db.delete(assetExtractionSuggestions).where(and(
    eq(assetExtractionSuggestions.ownerId, ownerId),
    eq(assetExtractionSuggestions.projectId, projectId),
  )).returning({ id: assetExtractionSuggestions.id });
  return rows.length;
}
