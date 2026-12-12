import 'server-only';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  assetExtractionSuggestions,
  chapterVersions,
  ideaCards,
  outputBlocks,
  type AssetExtractionSuggestionRow,
} from '@/lib/db/schema';
import { assertOwnsProject } from '@/lib/repo/writing';
import {
  EXTRACT_OBJECT_TYPES,
  contentDedupeKey,
  locateQuote,
  normalizeForDedupe,
  sha256Hex,
  type ExtractionCandidate,
} from '@/lib/knowledge/extract';
import { AI_SUGGESTION_PREFIX } from '@/lib/knowledge/extract-ai';

/**
 * P10.2 知识反向沉淀仓储：候选是建议，不是资产；作者确认/修改才写 idea_cards。
 * 每条资产保留章节与 offset 的原文位置，可回溯到写它的那一稿。
 *
 * P11.4b 修订：
 * ① 保存前必须证明「body.slice(offset, offset+length) === quote」，且 content_hash 对应
 *    真实来源版本（chapter_versions / output_blocks）。正文已改版时按原文重新定位，
 *    绝不把旧 offset 套到新正文上。
 * ② dedupe 用 SHA-256（dedupe_key + dedupe_hash 双写），不再用 32 位 FNV。
 * ③ 确认/修改/拒绝在同一事务内条件更新（WHERE status='pending' RETURNING），
 *    并发下只可能成功一次。
 */

async function requireProject(ownerId: string, projectId: string): Promise<void> {
  if (!await assertOwnsProject(ownerId, projectId)) throw new Error('找不到这本稿子');
}

export type ExtractionSourceKind = 'chapter' | 'output_block';

export type ExtractionSource = {
  kind: ExtractionSourceKind;
  /** 权威正文（服务端从版本表取，不是前端传入的） */
  body: string;
  /** 版本行 id：chapter_versions.id 或 output_blocks.id */
  versionId: string | null;
  contentHash: string;
};

/**
 * 解析权威来源版本：正文与 content_hash 都取自版本行，
 * 版本缺失时退回调用方传入的正文并如实记录 hash（旧数据无版本行时不伪造版本）。
 */
async function resolveSource(input: SaveExtractionInput): Promise<ExtractionSource> {
  const kind: ExtractionSourceKind = input.sourceKind ?? (input.blockId ? 'output_block' : 'chapter');
  if (kind === 'output_block' && input.blockId) {
    const [block] = await db.select().from(outputBlocks)
      .where(and(
        eq(outputBlocks.id, input.blockId),
        eq(outputBlocks.ownerId, input.ownerId),
        eq(outputBlocks.projectId, input.projectId),
      ))
      .limit(1);
    if (!block) throw new Error('找不到该正文块，拒绝写入抽取候选');
    const body = block.plainText || block.content;
    return {
      kind,
      body,
      versionId: block.id,
      contentHash: block.contentHash || sha256Hex(body),
    };
  }
  const [version] = await db.select().from(chapterVersions)
    .where(and(
      eq(chapterVersions.chapterId, input.chapterId),
      eq(chapterVersions.ownerId, input.ownerId),
    ))
    .orderBy(desc(chapterVersions.contentVersion))
    .limit(1);
  if (version) {
    return { kind: 'chapter', body: version.body, versionId: version.id, contentHash: sha256Hex(version.body) };
  }
  return { kind: 'chapter', body: input.chapterBody, versionId: null, contentHash: sha256Hex(input.chapterBody) };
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
  /** P11.3 写作输出块来源（可选；缺省按章节来源处理） */
  outputId?: string;
  blockId?: string;
  sourceKind?: ExtractionSourceKind;
  /** 生成建议时冻结的上下文快照，供回溯「当时看到的是什么」 */
  generationSnapshotId?: string;
};

/** 保存抽取候选；dedupe 冲突跳过，重复运行不产生重复候选。返回新落库条数。 */
export async function saveExtractionCandidates(input: SaveExtractionInput): Promise<number> {
  await requireProject(input.ownerId, input.projectId);
  const source = await resolveSource(input);
  let saved = 0;
  for (const c of input.candidates) {
    if (!EXTRACT_OBJECT_TYPES.includes(c.objectType)) continue;
    const quote = c.quote.trim();
    if (!quote) continue;
    // 真实定位：候选 offset 若在新正文里对不上，按原文重新扫描，绝不外推。
    const claimed = Number.isInteger(c.offset) && c.offset >= 0 && source.body.slice(c.offset, c.offset + quote.length) === quote
      ? { offset: c.offset, length: quote.length }
      : locateQuote(source.body, quote);
    if (!claimed) continue;
    const generationSource = c.generationSource === 'ai' ? 'ai' : 'rule';
    const content = generationSource === 'ai' && !c.content.startsWith(AI_SUGGESTION_PREFIX)
      ? `${AI_SUGGESTION_PREFIX}${c.content}`
      : c.content;
    const rows = await db.insert(assetExtractionSuggestions).values({
      ownerId: input.ownerId,
      projectId: input.projectId,
      chapterId: input.chapterId,
      quote,
      segmentOffset: claimed.offset,
      segmentLength: claimed.length,
      objectType: c.objectType,
      content,
      category: c.category,
      dedupeKey: contentDedupeKey(quote),
      dedupeHash: sha256Hex(normalizeForDedupe(quote)),
      status: 'pending',
      reason: '',
      sourceChapterTitle: input.chapterTitle,
      turnId: input.turnId ?? null,
      sourceVersionId: source.versionId,
      contentHash: source.contentHash,
      offset: claimed.offset,
      length: claimed.length,
      outputId: input.outputId ?? null,
      blockId: input.blockId ?? null,
      sourceKind: source.kind,
      generationSource,
      generationSnapshotId: input.generationSnapshotId ?? null,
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

/**
 * 作者处置候选：确认/修改落思想资产，拒绝只留原因；已处置不可再改。
 * 事务内条件更新（status='pending'），并发/重复点击最多成功一次。
 */
export async function decideExtractionCandidate(
  input: ExtractionDecisionInput,
): Promise<{ cardId: string } | null> {
  if (input.decision === 'rejected' && !input.reason?.trim()) throw new Error('拒绝抽取建议必须给原因');
  if (input.decision === 'modified' && !input.reason?.trim()) throw new Error('修改抽取建议必须说明依据');
  const reason = (input.reason ?? '').trim().slice(0, 500);
  const edited = input.decision === 'modified' ? (input.content ?? '').trim() : null;
  if (input.decision === 'modified' && !edited) throw new Error('确认或修改后内容不能为空');

  return db.transaction(async (tx) => {
    // 先抢占：只有仍为 pending 且属于本人的候选才能被处置，RETURNING 拿到真实数据。
    const [claimed] = await tx.update(assetExtractionSuggestions)
      .set({
        status: input.decision,
        reason,
        ...(input.decision === 'modified' ? { content: edited ?? '' } : {}),
        updatedAt: new Date(),
      })
      .where(and(
        eq(assetExtractionSuggestions.id, input.candidateId),
        eq(assetExtractionSuggestions.ownerId, input.ownerId),
        eq(assetExtractionSuggestions.status, 'pending'),
      ))
      .returning();
    if (!claimed) return null;
    if (input.decision === 'rejected') return null;

    const content = (edited ?? claimed.content).trim();
    if (!content) throw new Error('确认或修改后内容不能为空');
    const offset = claimed.offset ?? claimed.segmentOffset ?? 0;
    const sourceRef = claimed.blockId
      ? `block:${claimed.blockId}@${offset}`
      : `chapter:${claimed.chapterId}@${offset}`;
    const [card] = await tx.insert(ideaCards).values({
      projectId: claimed.projectId,
      ownerId: input.ownerId,
      tag: claimed.objectType,
      content,
      source: 'user',
      sourceRef,
      supports: claimed.category,
      counter: '',
      objectType: claimed.objectType,
      status: 'confirmed',
      confirmedRef: `extract:${claimed.id}`,
      turnId: claimed.turnId,
    }).returning({ id: ideaCards.id });
    if (!card) throw new Error('沉淀思想资产失败');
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
