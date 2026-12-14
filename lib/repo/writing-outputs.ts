import 'server-only';
import { createHash } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db/client';
import {
  outputBlocks,
  toolSelections,
  writingOutputs,
  writingTaskProfiles,
  type OutputBlockRow,
  type WritingOutputRow,
  type WritingTaskProfileRow,
} from '@/lib/db/schema';
import { mapLegacyChaptersToOutput } from '@/lib/p11/legacy-adapter';
import { validateBlockType } from '@/lib/p11/taxonomy';
import { sourceFingerprint, sourcePreview, tryMarkSourceChanged } from '@/lib/p157/sources';
import { isConfirmedBlock } from './output-blocks';
import {
  parseWritingTaskProfile,
  writingTaskProfileSchema,
  type WritingTaskProfile,
} from '@/lib/p11/profile';
import { assertOwnsProject, getBookForExport } from './writing';
import {
  insertResolvedProfileSnapshot,
  resolveSnapshotFields,
} from './profile-snapshots';

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** 越权/不存在统一错误，API 层映射为 404，不泄露归属细节。 */
export class WritingOutputAccessError extends Error {
  constructor(message = '找不到该写作输出') {
    super(message);
    this.name = 'WritingOutputAccessError';
  }
}

export type WritingOutputDetail = {
  output: WritingOutputRow;
  profile: WritingTaskProfileRow;
  snapshotId: string;
};

async function ownedOutput(ownerId: string, outputId: string): Promise<WritingOutputRow> {
  const [row] = await db
    .select()
    .from(writingOutputs)
    .where(and(eq(writingOutputs.id, outputId), eq(writingOutputs.ownerId, ownerId)))
    .limit(1);
  if (!row) throw new WritingOutputAccessError();
  return row;
}

async function requireProject(ownerId: string, projectId: string): Promise<void> {
  if (!(await assertOwnsProject(ownerId, projectId))) {
    throw new WritingOutputAccessError('找不到这本稿子');
  }
}

/** 列出项目下的输出；先校验项目归属，越权直接拒绝。 */
export async function listWritingOutputs(
  ownerId: string,
  projectId: string,
): Promise<WritingOutputRow[]> {
  await requireProject(ownerId, projectId);
  return db
    .select()
    .from(writingOutputs)
    .where(and(eq(writingOutputs.ownerId, ownerId), eq(writingOutputs.projectId, projectId)))
    .orderBy(desc(writingOutputs.createdAt));
}

/** 按 id 读取单个输出；跨 owner 返回 null，不泄露记录是否存在。 */
export async function getWritingOutput(
  ownerId: string,
  outputId: string,
): Promise<WritingOutputRow | null> {
  const [row] = await db
    .select()
    .from(writingOutputs)
    .where(and(eq(writingOutputs.id, outputId), eq(writingOutputs.ownerId, ownerId)))
    .limit(1);
  return row ?? null;
}

/** 取输出当前 Profile 版本，只用于展示与导出。 */
export async function getLatestProfile(
  ownerId: string,
  outputId: string,
): Promise<WritingTaskProfileRow | null> {
  await ownedOutput(ownerId, outputId);
  const [row] = await db
    .select()
    .from(writingTaskProfiles)
    .where(and(eq(writingTaskProfiles.ownerId, ownerId), eq(writingTaskProfiles.outputId, outputId)))
    .orderBy(desc(writingTaskProfiles.version))
    .limit(1);
  return row ?? null;
}

export type CreateWritingOutputInput = {
  projectId: string;
  title: string;
  profile: unknown;
  workflowStatus?: string | undefined;
};

/** 输出 + 首版 Profile + 首版快照必须在同一事务里落地，供创建与导入共用。 */
/** P12.4 供选题派生复用；topicId 可选，直接创作保持 NULL。 */
export async function insertWritingOutputInTx(
  tx: Transaction,
  ownerId: string,
  input: CreateWritingOutputInput,
  profile: WritingTaskProfile = parseWritingTaskProfile(input.profile),
  topicId: string | null = null,
): Promise<WritingOutputDetail> {
  const [output] = await tx
    .insert(writingOutputs)
    .values({
      ownerId,
      projectId: input.projectId,
      title: input.title,
      contentForm: profile.contentForm,
      primaryPurpose: profile.primaryPurpose,
      secondaryPurpose: profile.secondaryPurpose ?? null,
      channelFamily: profile.channelFamily,
      channelProfileId: profile.channelProfileId ?? null,
      channelProfileVersion: profile.channelProfileVersion ?? null,
      audience: profile.audience,
      taskConstraints: profile.constraints,
      workflowStatus: input.workflowStatus ?? 'draft',
      ...(topicId ? { primaryTopicId: topicId } : {}),
    })
    .returning();
  if (!output) throw new Error('写作输出写入失败：数据库没有返回记录');
  const [profileRow] = await tx
    .insert(writingTaskProfiles)
    .values({ ownerId, outputId: output.id, projectId: input.projectId, profileJson: profile, version: 1 })
    .returning();
  if (!profileRow) throw new Error('Profile 写入失败：数据库没有返回记录');
  const resolved = await resolveSnapshotFields(ownerId, input.projectId, profile);
  const snapshot = await insertResolvedProfileSnapshot(
    ownerId,
    {
      outputId: output.id,
      profile,
      rules: resolved.rules,
      tools: resolved.tools,
      workflowVersion: resolved.workflowVersion,
      outputSchemaVersion: resolved.outputSchemaVersion,
      generationParams: { p11Conflicts: resolved.conflicts },
    },
    tx,
  );
  if (resolved.tools.length > 0) {
    await tx.insert(toolSelections).values(
      resolved.tools.map((tool) => ({
        ownerId,
        projectId: input.projectId,
        snapshotId: snapshot.id,
        toolKey: tool.id,
        version: tool.version,
        reason: tool.reason ?? '',
      })),
    );
  }
  const [updated] = await tx
    .update(writingOutputs)
    .set({ latestResolvedProfileId: snapshot.id, updatedAt: new Date() })
    .where(eq(writingOutputs.id, output.id))
    .returning();
  if (!updated) throw new Error('写作输出快照指针写入失败');
  return { output: updated, profile: profileRow, snapshotId: snapshot.id };
}

/** 创建输出时产生首版 Profile 与首版不可变快照；不做规则/工具解析。 */
export async function createWritingOutput(
  ownerId: string,
  input: CreateWritingOutputInput,
): Promise<WritingOutputDetail> {
  const profile = parseWritingTaskProfile(input.profile);
  await requireProject(ownerId, input.projectId);
  const detail = await db.transaction((tx) => insertWritingOutputInTx(tx, ownerId, input, profile));
  await tryMarkSourceChanged({
    ownerId,
    sourceType: 'writing_output',
    sourceId: detail.output.id,
    fingerprint: sourceFingerprint(sourcePreview(detail.output.title)),
  });
  return detail;
}

/** 配置改变写新版本 + 新快照，旧 Profile 与旧快照原样保留。 */
export async function createProfileVersion(
  ownerId: string,
  outputId: string,
  rawProfile: unknown,
): Promise<WritingOutputDetail> {
  const output = await ownedOutput(ownerId, outputId);
  const profile = parseWritingTaskProfile(rawProfile);
  return db.transaction(async (tx) => {
    const versions = await tx
      .select({ version: writingTaskProfiles.version })
      .from(writingTaskProfiles)
      .where(and(eq(writingTaskProfiles.ownerId, ownerId), eq(writingTaskProfiles.outputId, outputId)));
    const version = versions.reduce((max, row) => Math.max(max, row.version), 0) + 1;
    const [profileRow] = await tx
      .insert(writingTaskProfiles)
      .values({ ownerId, outputId, projectId: output.projectId, profileJson: profile, version })
      .returning();
    if (!profileRow) throw new Error('Profile 新版本写入失败');
    const resolved = await resolveSnapshotFields(ownerId, output.projectId, profile);
    const snapshot = await insertResolvedProfileSnapshot(
      ownerId,
      {
        outputId,
        profile,
        rules: resolved.rules,
        tools: resolved.tools,
        workflowVersion: resolved.workflowVersion,
        outputSchemaVersion: resolved.outputSchemaVersion,
      },
      tx,
    );
    if (resolved.tools.length > 0) {
      await tx.insert(toolSelections).values(
        resolved.tools.map((tool) => ({
          ownerId,
          projectId: output.projectId,
          snapshotId: snapshot.id,
          toolKey: tool.id,
          version: tool.version,
          reason: tool.reason ?? '',
        })),
      );
    }
    const [updated] = await tx
      .update(writingOutputs)
      .set({
        contentForm: profile.contentForm,
        primaryPurpose: profile.primaryPurpose,
        secondaryPurpose: profile.secondaryPurpose ?? null,
        channelFamily: profile.channelFamily,
        channelProfileId: profile.channelProfileId ?? null,
        channelProfileVersion: profile.channelProfileVersion ?? null,
        audience: profile.audience,
        taskConstraints: profile.constraints,
        latestResolvedProfileId: snapshot.id,
        updatedAt: new Date(),
      })
      .where(eq(writingOutputs.id, outputId))
      .returning();
    if (!updated) throw new Error('写作输出更新失败');
    return { output: updated, profile: profileRow, snapshotId: snapshot.id };
  });
}

/** 仅改标题/状态/归档标记，不触碰 Profile、正文与历史快照。 */
export async function updateWritingOutputMeta(
  ownerId: string,
  outputId: string,
  patch: { title?: string | undefined; workflowStatus?: string | undefined; archivedAt?: Date | null | undefined },
): Promise<WritingOutputRow> {
  await ownedOutput(ownerId, outputId);
  const values: {
    title?: string | undefined;
    workflowStatus?: string | undefined;
    archivedAt?: Date | null | undefined;
    updatedAt: Date;
  } = { updatedAt: new Date() };
  if (patch.title !== undefined) values.title = patch.title;
  if (patch.workflowStatus !== undefined) values.workflowStatus = patch.workflowStatus;
  if (patch.archivedAt !== undefined) values.archivedAt = patch.archivedAt;
  const [row] = await db
    .update(writingOutputs)
    .set(values)
    .where(and(eq(writingOutputs.id, outputId), eq(writingOutputs.ownerId, ownerId)))
    .returning();
  if (!row) throw new WritingOutputAccessError();
  return row;
}

/** 旧长篇只读视图：不创建任何 writing_outputs / output_blocks，不改历史章节。 */
export async function getLegacyOutputView(ownerId: string, projectId: string) {
  const book = await getBookForExport(ownerId, projectId);
  if (!book) return null;
  return mapLegacyChaptersToOutput({
    projectId,
    title: book.project.title,
    chapters: book.chapters.map((c) => ({
      idx: c.idx,
      title: c.title,
      claim: c.claim,
      body: c.body,
      contentVersion: c.contentVersion,
    })),
  });
}

/** 输出物导出：只含输出 JSON 与块，不碰项目资产包、不导出任何密钥。 */
export const outputExportSchema = z
  .object({
    format: z.literal('wengao-writing-output-v1'),
    exportedAt: z.string(),
    output: z.object({
      id: z.string().uuid(),
      projectId: z.string().uuid(),
      title: z.string(),
      workflowStatus: z.string(),
    }),
    profile: writingTaskProfileSchema,
    blocks: z.array(
      z.object({
        ordinal: z.number().int().positive(),
        blockType: z.string().min(1),
        title: z.string(),
        content: z.string(),
        contentVersion: z.number().int().positive(),
        structured: z.record(z.string(), z.unknown()).optional(),
        sourceRefs: z.array(z.unknown()).optional(),
        /** P11.3：AI 块未经作者确认时标待确认，不当正式正文 */
        confirmedBy: z.string().nullable().optional(),
        pending: z.boolean().optional(),
      }),
    ),
  })
  .superRefine((payload, ctx) => {
    const seen = new Set<string>();
    payload.blocks.forEach((block, index) => {
      const key = `${block.ordinal}:${block.contentVersion}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['blocks', index, 'ordinal'],
          message: `重复的 (ordinal, contentVersion)：${block.ordinal}/${block.contentVersion}`,
        });
      } else {
        seen.add(key);
      }
      const blockType = validateBlockType(payload.profile.contentForm, block.blockType);
      if (!blockType.ok) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['blocks', index, 'blockType'],
          message: blockType.reason,
        });
      }
    });
  });

export type OutputExportPayload = z.infer<typeof outputExportSchema>;

/** 组装单输出 JSON：只含输出、Profile 与最新块版本，无资产包字段。 */
export async function buildOutputExport(
  ownerId: string,
  outputId: string,
): Promise<OutputExportPayload> {
  const output = await ownedOutput(ownerId, outputId);
  const profile = await getLatestProfile(ownerId, outputId);
  if (!profile) throw new Error('输出缺少 Profile，无法导出');
  const blocks = await db
    .select()
    .from(outputBlocks)
    .where(and(eq(outputBlocks.ownerId, ownerId), eq(outputBlocks.outputId, outputId)))
    .orderBy(outputBlocks.ordinal, outputBlocks.contentVersion);
  const latest = new Map<number, OutputBlockRow>();
  for (const block of blocks) latest.set(block.ordinal, block);
  return {
    format: 'wengao-writing-output-v1',
    exportedAt: new Date().toISOString(),
    output: {
      id: output.id,
      projectId: output.projectId,
      title: output.title,
      workflowStatus: output.workflowStatus,
    },
    profile: profile.profileJson,
    blocks: [...latest.values()].map((block) => ({
      ordinal: block.ordinal,
      blockType: block.blockType,
      title: block.title,
      content: block.content,
      contentVersion: block.contentVersion,
      structured: block.structured,
      sourceRefs: block.sourceRefs,
      confirmedBy: block.confirmedBy ?? null,
      pending: !isConfirmedBlock(block),
    })),
  };
}

/** 将输出 JSON 转为 Markdown 文本；未确认 AI 块明确标「待确认」，不冒充正式正文。 */
export function outputExportToMarkdown(payload: OutputExportPayload): string {
  const lines = [`# ${payload.output.title}`, '', `> ${payload.profile.contentForm} / ${payload.profile.primaryPurpose}`, ''];
  for (const block of payload.blocks) {
    const heading = block.title || `${block.blockType} ${block.ordinal}`;
    lines.push(`## ${block.pending ? '【待确认】' : ''}${heading}`, '', block.content, '');
  }
  return lines.join('\n');
}

/** 导入：只重建输出物；校验项目归属，历史资产与凭证一概不碰。 */
export async function importWritingOutput(
  ownerId: string,
  raw: unknown,
): Promise<WritingOutputDetail> {
  const parsed = outputExportSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? '输出文件校验失败');
  }
  const payload = parsed.data;
  await requireProject(ownerId, payload.output.projectId);
  return db.transaction(async (tx) => {
    const created = await insertWritingOutputInTx(
      tx,
      ownerId,
      {
        projectId: payload.output.projectId,
        title: payload.output.title,
        profile: payload.profile satisfies WritingTaskProfile,
        workflowStatus: payload.output.workflowStatus,
      },
      payload.profile,
    );
    for (const block of payload.blocks) {
      const blockType = validateBlockType(payload.profile.contentForm, block.blockType);
      if (!blockType.ok) throw new Error(blockType.reason);
      await tx.insert(outputBlocks).values({
        ownerId,
        outputId: created.output.id,
        projectId: payload.output.projectId,
        ordinal: block.ordinal,
        blockType: block.blockType,
        title: block.title,
        content: block.content,
        plainText: block.content.replace(/^#{1,6}\s*/gm, '').replace(/[*_`>]/g, '').trim(),
        structured: block.structured ?? {},
        contentVersion: block.contentVersion,
        resolvedProfileSnapshotId: created.snapshotId,
        sourceRefs: block.sourceRefs ?? [],
        contentHash: createHash('sha256').update(block.content).digest('hex'),
      });
    }
    return created;
  });
}
