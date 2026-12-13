import 'server-only';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { dailyEntries, dailyEntryAiRuns } from '@/lib/db/schema';
import { proposeCoach, validateProposal } from '@/lib/p13/coach';
import { ENTRY_TYPES } from '@/lib/p13/shared';
import { DailyEntryAccessError, requireActiveEntry } from './daily-entries';

export class CoachAccessError extends Error {
  constructor(message = '整理记录不存在') {
    super(message);
    this.name = 'CoachAccessError';
  }
}

/**
 * 生成整理运行：确定性提案，标 source_kind=deterministic；原文绝不改动。
 * 同一记录重复整理生成新版本运行记录（保留历史），但请求方应自行做幂等。
 *
 * P13.8.6：软删除的记录不得再被整理——统一走 requireActiveEntry。
 */
export async function runDailyCoach(ownerId: string, entryId: string) {
  const entry = await requireActiveEntry(ownerId, entryId);

  const proposal = proposeCoach(entry.rawInput, entry.entryType);
  const checked = validateProposal(proposal);
  if (!checked.ok) throw new CoachAccessError(checked.reason);

  const [run] = await db.insert(dailyEntryAiRuns).values({
    ownerId,
    entryId,
    status: 'done',
    summary: proposal.summary,
    inferredType: proposal.suggestedType,
    suggestions: proposal.suggestions as unknown as object[],
    sourceKind: 'deterministic',
    promptVersion: 'p13.3-deterministic-v1',
    modelName: '',
  }).returning();
  if (!run) throw new CoachAccessError('保存整理结果失败');

  return {
    runId: run.id,
    proposal: checked.proposal,
    note: '这是按原文机械整理的确定性建议，不是模型生成；推断项均标为未确认，需你逐项确认。原文未被改动。',
  };
}

/** 列出某条记录的整理历史（owner 隔离）；软删除记录不再对外返回历史。 */
export async function listDailyCoachRuns(ownerId: string, entryId: string) {
  await requireActiveEntry(ownerId, entryId);
  return db.select().from(dailyEntryAiRuns)
    .where(and(eq(dailyEntryAiRuns.ownerId, ownerId), eq(dailyEntryAiRuns.entryId, entryId)))
    .orderBy(desc(dailyEntryAiRuns.createdAt));
}

/**
 * 作者接受类型建议：只改自己的 entryType 元数据，不碰原文。
 * P13.8.6：软删除记录拒绝；P13.8.10：类型值必须属于服务端枚举，不接受任意字符串。
 */
export async function acceptSuggestedType(ownerId: string, entryId: string, runId: string): Promise<void> {
  await requireActiveEntry(ownerId, entryId);
  const [run] = await db.select().from(dailyEntryAiRuns)
    .where(and(eq(dailyEntryAiRuns.id, runId), eq(dailyEntryAiRuns.ownerId, ownerId), eq(dailyEntryAiRuns.entryId, entryId)))
    .limit(1);
  if (!run) throw new CoachAccessError();
  if (!run.inferredType) throw new CoachAccessError('这次整理没有类型建议');
  if (!(ENTRY_TYPES as readonly string[]).includes(run.inferredType)) {
    throw new CoachAccessError('类型建议不在允许的枚举内');
  }
  const [updated] = await db.update(dailyEntries).set({ entryType: run.inferredType, updatedAt: new Date() })
    .where(and(
      eq(dailyEntries.id, entryId),
      eq(dailyEntries.ownerId, ownerId),
      isNull(dailyEntries.deletedAt),
    ))
    .returning({ id: dailyEntries.id });
  if (!updated) throw new DailyEntryAccessError();
}
