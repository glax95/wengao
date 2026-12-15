import 'server-only';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  topicInterviewSummaries,
  type TopicInterviewSummaryRow,
} from '@/lib/db/schema';
import { assertOwnsProject } from '@/lib/repo/writing';

/**
 * P16 §8.4：采访小结是派生数据，单独版本化；作者可修改/确认，
 * 但绝不覆盖问题、回答、素材候选历史。
 */
export async function saveTopicInterviewSummary(input: {
  ownerId: string;
  projectId: string;
  topicId: string;
  sessionId?: string | undefined;
  payloadJson: Record<string, unknown>;
  modelStatus?: 'rule' | 'model' | 'fallback' | 'unconfigured';
  promptVersion?: string;
  requestKey: string;
  status?: 'draft' | 'pending' | 'confirmed';
}): Promise<TopicInterviewSummaryRow> {
  if (!(await assertOwnsProject(input.ownerId, input.projectId))) throw new Error('找不到这本稿子');
  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(topicInterviewSummaries)
      .where(and(
        eq(topicInterviewSummaries.ownerId, input.ownerId),
        eq(topicInterviewSummaries.requestKey, input.requestKey),
      ))
      .limit(1);
    if (existing) return existing;
    const [maxRow] = await tx.select({
      max: sql<number>`coalesce(max(${topicInterviewSummaries.version}), 0)::int`,
    }).from(topicInterviewSummaries)
      .where(and(
        eq(topicInterviewSummaries.ownerId, input.ownerId),
        eq(topicInterviewSummaries.topicId, input.topicId),
      ));
    const version = (maxRow?.max ?? 0) + 1;
    const [row] = await tx.insert(topicInterviewSummaries).values({
      ownerId: input.ownerId,
      projectId: input.projectId,
      topicId: input.topicId,
      version,
      status: input.status ?? 'draft',
      payloadJson: input.payloadJson,
      modelStatus: input.modelStatus ?? 'rule',
      promptVersion: (input.promptVersion ?? 'p16-rule-summary-v1').slice(0, 120),
      requestKey: input.requestKey.slice(0, 200),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    }).returning();
    if (!row) throw new Error('采访小结保存失败');
    return row;
  });
}

/** 读取指定主题最新版本的采访小结，不校验项目归属，仅供已鉴权上下文调用。 */
export async function getLatestTopicInterviewSummary(
  ownerId: string,
  topicId: string,
): Promise<TopicInterviewSummaryRow | null> {
  const [row] = await db.select().from(topicInterviewSummaries)
    .where(and(
      eq(topicInterviewSummaries.ownerId, ownerId),
      eq(topicInterviewSummaries.topicId, topicId),
    ))
    .orderBy(desc(topicInterviewSummaries.version))
    .limit(1);
  return row ?? null;
}

/** 按项目与主题列出历史采访小结（最多 50 条），不覆盖任何历史版本。 */
export async function listTopicInterviewSummaries(
  ownerId: string,
  projectId: string,
  topicId: string,
): Promise<TopicInterviewSummaryRow[]> {
  if (!(await assertOwnsProject(ownerId, projectId))) throw new Error('找不到这本稿子');
  return db.select().from(topicInterviewSummaries)
    .where(and(
      eq(topicInterviewSummaries.ownerId, ownerId),
      eq(topicInterviewSummaries.projectId, projectId),
      eq(topicInterviewSummaries.topicId, topicId),
    ))
    .orderBy(desc(topicInterviewSummaries.version))
    .limit(50);
}

/** 作者修改后的小结确认：只改派生小结，不改历史问答，重复确认幂等。 */
export async function confirmTopicInterviewSummary(input: {
  ownerId: string;
  projectId: string;
  summaryId: string;
  authorNote: string;
}): Promise<TopicInterviewSummaryRow | null> {
  if (!(await assertOwnsProject(input.ownerId, input.projectId))) throw new Error('找不到这本稿子');
  const [row] = await db.update(topicInterviewSummaries)
    .set({
      status: 'confirmed',
      authorNote: input.authorNote.slice(0, 4000),
      updatedAt: new Date(),
    })
    .where(and(
      eq(topicInterviewSummaries.id, input.summaryId),
      eq(topicInterviewSummaries.ownerId, input.ownerId),
      eq(topicInterviewSummaries.projectId, input.projectId),
    ))
    .returning();
  return row ?? null;
}
