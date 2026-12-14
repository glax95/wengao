import 'server-only';
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, lt, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { outputBlocks, writingOutputs, type OutputBlockRow } from '@/lib/db/schema';
import { validateBlockType } from '@/lib/p11/taxonomy';
import { validateStructured } from '@/lib/p11/output-schemas';
import { sourceFingerprint, sourcePreview, tryMarkSourceChanged } from '@/lib/p157/sources';

export type AddBlockInput = {
  outputId: string;
  ordinal?: number | undefined;
  blockType: string;
  title?: string | undefined;
  content: string;
  structured?: Record<string, unknown> | undefined;
  sourceRefs?: unknown[] | undefined;
  createdBy?: 'user' | 'ai' | undefined;
  turnId?: string | null | undefined;
};

export class BlockValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BlockValidationError';
  }
}

/** 输出不存在或越权：GET route 只捕获此类型映射为 404。 */
export class OutputBlockNotFoundError extends BlockValidationError {
  constructor() {
    super('找不到该写作输出，拒绝写入正文块');
    this.name = 'OutputBlockNotFoundError';
  }
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false;
  return (error as { code?: unknown }).code === '23505';
}

const MAX_VERSION_INSERT_ATTEMPTS = 3;

function toPlainText(content: string): string {
  return content.replace(/^#{1,6}\s*/gm, '').replace(/[*_`>]/g, '').trim();
}

/** no-source 候选：AI 块没有素材来源时必须显式标待确认，否则不是合法草稿。 */
function hasAiTrace(sourceRefs: unknown[], structured: Record<string, unknown>): boolean {
  if (sourceRefs.length > 0) return true;
  return structured.noSource === true || structured.trace === 'no-source' || structured.traceStatus === 'no-source-pending';
}

/**
 * 判断块是否可作为正式正文：作者手写块天然是正式正文；AI 块须经作者逐块确认。
 * 供导出与 UI 复用，避免各写一套「待确认」口径。
 */
export function isConfirmedBlock(block: Pick<OutputBlockRow, 'createdBy' | 'confirmedBy'>): boolean {
  return block.createdBy !== 'ai' || Boolean(block.confirmedBy);
}

async function ownedOutput(ownerId: string, outputId: string) {
  const [row] = await db
    .select()
    .from(writingOutputs)
    .where(and(eq(writingOutputs.id, outputId), eq(writingOutputs.ownerId, ownerId)))
    .limit(1);
  if (!row) throw new OutputBlockNotFoundError();
  return row;
}

/**
 * 同一 ordinal 每次保存新增 content_version，不覆盖旧版本。
 * 块版本回指输出当时的快照指针，历史作品不随配置变化。
 */
export async function addOutputBlock(
  ownerId: string,
  input: AddBlockInput,
): Promise<OutputBlockRow> {
  const output = await ownedOutput(ownerId, input.outputId);
  const blockType = validateBlockType(output.contentForm, input.blockType);
  if (!blockType.ok) throw new BlockValidationError(blockType.reason);
  const text = input.content.trim();
  if (!text) throw new BlockValidationError('正文不能为空');
  // P11.3：写入前按输出形态校验块类型与结构化字段；校验失败直接抛错，绝不插入半成品。
  const structured = input.structured ?? {};
  const shape = validateStructured(output.contentForm, input.blockType, structured);
  if (!shape.ok) throw new BlockValidationError(shape.reason);
  const sourceRefs = input.sourceRefs ?? [];
  const createdBy = input.createdBy ?? 'user';
  if (createdBy === 'ai' && !hasAiTrace(sourceRefs, structured)) {
    throw new BlockValidationError('AI 草稿块必须有非空 source_refs，或显式标 no-source 待确认，才能写入');
  }

  for (let attempt = 1; attempt <= MAX_VERSION_INSERT_ATTEMPTS; attempt += 1) {
    const existing = await db
      .select({ ordinal: outputBlocks.ordinal, version: outputBlocks.contentVersion })
      .from(outputBlocks)
      .where(and(eq(outputBlocks.ownerId, ownerId), eq(outputBlocks.outputId, output.id)));
    const nextOrdinal =
      input.ordinal ?? (existing.length === 0 ? 1 : Math.max(...existing.map((b) => b.ordinal)) + 1);
    const currentVersion = existing
      .filter((b) => b.ordinal === nextOrdinal)
      .reduce((max, b) => Math.max(max, b.version), 0);
    try {
      const [row] = await db
        .insert(outputBlocks)
        .values({
          ownerId,
          outputId: output.id,
          projectId: output.projectId,
          ordinal: nextOrdinal,
          blockType: input.blockType,
          title: input.title ?? '',
          content: input.content,
          plainText: toPlainText(input.content),
          structured,
          contentVersion: currentVersion + 1,
          resolvedProfileSnapshotId: output.latestResolvedProfileId,
          sourceRefs,
          createdBy,
          turnId: input.turnId ?? null,
          contentHash: createHash('sha256').update(input.content).digest('hex'),
        })
        .returning();
      if (!row) throw new Error('正文块写入失败：数据库没有返回记录');
      await tryMarkSourceChanged({
        ownerId,
        sourceType: 'writing_output',
        sourceId: output.id,
        fingerprint: sourceFingerprint(sourcePreview(row.plainText)),
      });
      return row;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      if (attempt === MAX_VERSION_INSERT_ATTEMPTS) {
        throw new BlockValidationError(
          `正文块版本竞争写入失败：ordinal ${nextOrdinal} 的 version ${currentVersion + 1} 已被占用，请重试`,
        );
      }
    }
  }
  throw new BlockValidationError('正文块写入失败');
}

/**
 * 取同一 ordinal 的上一版本内容哈希；不存在返回 null。
 * P13.5 用它区分「真实正文变更」与重复提交，只有哈希变化才记写作进展。
 */
export async function previousBlockHash(
  ownerId: string,
  outputId: string,
  ordinal: number,
  beforeVersion: number,
): Promise<string | null> {
  const rows = await db
    .select({ contentHash: outputBlocks.contentHash })
    .from(outputBlocks)
    .where(and(
      eq(outputBlocks.ownerId, ownerId),
      eq(outputBlocks.outputId, outputId),
      eq(outputBlocks.ordinal, ordinal),
      lt(outputBlocks.contentVersion, beforeVersion),
    ))
    .orderBy(desc(outputBlocks.contentVersion))
    .limit(1);
  return rows[0]?.contentHash ?? null;
}

/** 默认只返回每个 ordinal 的最新版本；allVersions=true 供历史审计。 */
export async function listOutputBlocks(
  ownerId: string,
  outputId: string,
  allVersions = false,
): Promise<OutputBlockRow[]> {
  const output = await ownedOutput(ownerId, outputId);
  const rows = await db
    .select()
    .from(outputBlocks)
    .where(and(eq(outputBlocks.ownerId, ownerId), eq(outputBlocks.outputId, output.id)))
    .orderBy(asc(outputBlocks.ordinal), desc(outputBlocks.contentVersion));
  if (allVersions) return rows;
  const seen = new Set<number>();
  return rows.filter((row) => {
    if (seen.has(row.ordinal)) return false;
    seen.add(row.ordinal);
    return true;
  });
}

/**
 * 作者逐块确认：只在当前版本行写 confirmed_by，不新增版本、不覆盖历史。
 * 跨 owner 或块不存在抛可读错误；AI 块须有块级来源或 no-source 候选才可确认。
 */
export async function confirmOutputBlock(
  ownerId: string,
  outputId: string,
  blockId: string,
  confirmedBy: string,
): Promise<OutputBlockRow> {
  const who = confirmedBy.trim();
  if (!who) throw new BlockValidationError('确认人不能为空');
  const [existing] = await db
    .select()
    .from(outputBlocks)
    .where(and(
      eq(outputBlocks.id, blockId),
      eq(outputBlocks.outputId, outputId),
      eq(outputBlocks.ownerId, ownerId),
    ))
    .limit(1);
  if (!existing) throw new BlockValidationError('找不到该正文块，拒绝确认');
  if (existing.createdBy === 'ai' && !hasAiTrace(existing.sourceRefs ?? [], existing.structured ?? {})) {
    throw new BlockValidationError('该 AI 块没有块级 TRACE 或 no-source 候选，不能确认');
  }
  const [row] = await db
    .update(outputBlocks)
    .set({ confirmedBy: who, updatedAt: sql`now()` })
    .where(and(eq(outputBlocks.id, blockId), eq(outputBlocks.outputId, outputId), eq(outputBlocks.ownerId, ownerId)))
    .returning();
  if (!row) throw new BlockValidationError('正文块确认失败：数据库没有返回记录');
  return row;
}

/** 采纳 AI 草稿块：与确认共用一条写路径，但只接受 created_by=ai 的块，避免误采纳作者原文。 */
export async function adoptAiOutputBlock(
  ownerId: string,
  outputId: string,
  blockId: string,
  confirmedBy: string,
): Promise<OutputBlockRow> {
  const [existing] = await db
    .select({ createdBy: outputBlocks.createdBy })
    .from(outputBlocks)
    .where(and(eq(outputBlocks.id, blockId), eq(outputBlocks.outputId, outputId), eq(outputBlocks.ownerId, ownerId)))
    .limit(1);
  if (!existing) throw new BlockValidationError('找不到该正文块，拒绝采纳');
  if (existing.createdBy !== 'ai') throw new BlockValidationError('只有 AI 草稿块需要采纳');
  return confirmOutputBlock(ownerId, outputId, blockId, confirmedBy);
}

/** 只取已确认块：作者手写块默认算正式正文，AI 块须有 confirmed_by。 */
export async function listConfirmedOutputBlocks(
  ownerId: string,
  outputId: string,
): Promise<OutputBlockRow[]> {
  const rows = await listOutputBlocks(ownerId, outputId);
  return rows.filter(isConfirmedBlock);
}
