import 'server-only';
import { and, asc, desc, eq, gte, inArray, isNull, notInArray } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { habitActivities, outputBlocks, writingOutputs, type OutputBlockRow } from '@/lib/db/schema';
import { chooseCarryTask, type CarryBlock, type CarryCandidate } from '@/lib/p13/carry';
import { recentLocalDates, todayInTimezone } from '@/lib/p13/shared';
import { getOwnerTimezone } from './daily-entries';
import { recordWritingProgress } from './habits';
import { previousBlockHash } from './output-blocks';

const MAX_CANDIDATES = 100;
const PROGRESS_WINDOW_DAYS = 14;

/**
 * 列出当前 owner 未完成的写作任务（owner 级隔离）。
 * 最近编辑时刻取输出更新时刻与当前版本正文创建时刻的较大者，不用创建时间。
 */
export async function listOwnerWritingTasks(ownerId: string): Promise<CarryCandidate[]> {
  const timezone = await getOwnerTimezone(ownerId);
  const outputs = await db.select().from(writingOutputs)
    .where(and(
      eq(writingOutputs.ownerId, ownerId),
      isNull(writingOutputs.archivedAt),
      notInArray(writingOutputs.workflowStatus, ['done', 'archived']),
    ))
    .orderBy(desc(writingOutputs.updatedAt))
    .limit(MAX_CANDIDATES);
  if (outputs.length === 0) return [];

  const ids = outputs.map((o) => o.id);
  const rows = await db.select().from(outputBlocks)
    .where(and(eq(outputBlocks.ownerId, ownerId), inArray(outputBlocks.outputId, ids)))
    .orderBy(asc(outputBlocks.ordinal), desc(outputBlocks.contentVersion));

  const blocksByOutput = new Map<string, CarryBlock[]>();
  const lastBlockEdit = new Map<string, number>();
  for (const row of rows) {
    const current = blocksByOutput.get(row.outputId) ?? [];
    if (current.some((b) => b.ordinal === row.ordinal)) continue;
    current.push({
      id: row.id,
      ordinal: row.ordinal,
      blockType: row.blockType,
      title: row.title,
      plainText: row.plainText,
      createdBy: row.createdBy,
      confirmedBy: row.confirmedBy,
      sourceRefs: row.sourceRefs ?? [],
      structured: row.structured ?? {},
    });
    blocksByOutput.set(row.outputId, current);
    const stamp = row.createdAt.getTime();
    lastBlockEdit.set(row.outputId, Math.max(lastBlockEdit.get(row.outputId) ?? 0, stamp));
  }

  const windowStart = recentLocalDates(PROGRESS_WINDOW_DAYS, timezone)[0];
  const progressed = windowStart
    ? await db.select({ targetId: habitActivities.targetId }).from(habitActivities)
      .where(and(
        eq(habitActivities.ownerId, ownerId),
        eq(habitActivities.activityType, 'writing_progress'),
        eq(habitActivities.targetKind, 'writing_task'),
        inArray(habitActivities.targetId, ids),
        gte(habitActivities.localDate, windowStart),
      ))
      .groupBy(habitActivities.targetId)
    : [];
  const progressedIds = new Set(progressed.map((r) => r.targetId));

  return outputs.map((output) => {
    const latest = Math.max(output.updatedAt.getTime(), lastBlockEdit.get(output.id) ?? 0);
    return {
      id: output.id,
      projectId: output.projectId,
      title: output.title,
      contentForm: output.contentForm,
      workflowStatus: output.workflowStatus,
      lastEditedAt: new Date(latest).toISOString(),
      blocks: blocksByOutput.get(output.id) ?? [],
      recentProgress: progressedIds.has(output.id),
    };
  });
}

/**
 * 首页接力快照：只给一个继续项与一个最小动作；没有未完成任务时 decision 为 null。
 */
export async function getCarrySnapshot(ownerId: string) {
  const tasks = await listOwnerWritingTasks(ownerId);
  return { totalTasks: tasks.length, decision: chooseCarryTask(tasks) };
}

/**
 * 正文块成功写入后调用：作者手写块且内容哈希确实变化才记一次 writing_progress。
 * AI 块、未保存编辑、确认/采纳、查看页面均不产生活动。
 */
export async function noteWritingProgressForBlock(
  ownerId: string,
  outputId: string,
  block: Pick<OutputBlockRow, 'ordinal' | 'contentVersion' | 'contentHash' | 'createdBy'>,
): Promise<boolean> {
  if (block.createdBy === 'ai') return false;
  const previous = await previousBlockHash(ownerId, outputId, block.ordinal, block.contentVersion);
  if (previous === block.contentHash) return false;
  const timezone = await getOwnerTimezone(ownerId);
  return recordWritingProgress(ownerId, outputId, todayInTimezone(timezone), timezone);
}
