import 'server-only';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db/client';
import { topicTaskLinks, topics, writingOutputs } from '@/lib/db/schema';
import { insertWritingOutputInTx } from '@/lib/repo/writing-outputs';
import { assertOwnsProject } from '@/lib/repo/writing';
import { buildProfileFromTopic, buildTopicSourceSnapshot } from '@/lib/p12/topic-to-task';
import { CONTENT_FORM_IDS, CHANNEL_FAMILY_IDS } from '@/lib/p11/taxonomy';

export class TopicTaskError extends Error {
  constructor(message = '选题任务关系不存在') { super(message); this.name = 'TopicTaskError'; }
}

const deriveSchema = z.object({
  projectId: z.string().uuid(),
  title: z.string().trim().min(1).max(300),
  contentForm: z.enum(CONTENT_FORM_IDS),
  primaryPurpose: z.string().trim().min(1).max(40),
  secondaryPurpose: z.string().trim().max(40).optional(),
  channelFamily: z.enum(CHANNEL_FAMILY_IDS),
  targetDurationSeconds: z.number().int().positive().max(86400).optional(),
  valuePromise: z.string().trim().max(1000).optional(),
  callToAction: z.string().trim().max(1000).optional(),
});

/** 从选题创建写作任务：复用 P11 事务函数，关联与快照同事务，失败零副作用。 */
export async function deriveTaskFromTopic(ownerId: string, topicId: string, raw: unknown) {
  const parsed = deriveSchema.safeParse(raw);
  if (!parsed.success) throw new TopicTaskError(parsed.error.issues[0]?.message ?? '任务参数不合法');
  const [topic] = await db.select().from(topics)
    .where(and(eq(topics.id, topicId), eq(topics.ownerId, ownerId))).limit(1);
  if (!topic) throw new TopicTaskError('找不到这条选题');
  if (!(await assertOwnsProject(ownerId, parsed.data.projectId))) throw new TopicTaskError('找不到这个项目');

  const snapshot = buildTopicSourceSnapshot(topic);
  const profile = buildProfileFromTopic(topic, parsed.data);
  const countRows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(topicTaskLinks)
    .where(and(eq(topicTaskLinks.ownerId, ownerId), eq(topicTaskLinks.topicId, topic.id)));
  const isFirstTask = (countRows[0]?.count ?? 0) === 0;
  return db.transaction(async (tx) => {
    const created = await insertWritingOutputInTx(
      tx, ownerId,
      {
        projectId: parsed.data.projectId,
        title: parsed.data.title,
        profile,
        workflowStatus: 'draft',
      },
      undefined,
      topic.id,
    );
    await tx.insert(topicTaskLinks).values({
      ownerId,
      topicId: topic.id,
      outputId: created.output.id,
      isPrimary: isFirstTask,
      sourceSnapshot: snapshot as unknown as Record<string, unknown>,
    });
    // 任务创建后选题进入创作中；若已归档则先恢复，不自动改变作品正文。
    await tx.update(topics).set({
      status: 'in_progress',
      archivedAt: null,
      updatedAt: new Date(),
    }).where(and(eq(topics.id, topic.id), eq(topics.ownerId, ownerId)));
    return { output: created.output, snapshotId: created.snapshotId, sourceSnapshot: snapshot };
  });
}

/** 列出选题派生的任务，owner 双向隔离。 */
export async function listTopicTasks(ownerId: string, topicId: string) {
  return db
    .select({ link: topicTaskLinks, output: writingOutputs })
    .from(topicTaskLinks)
    .innerJoin(writingOutputs, eq(topicTaskLinks.outputId, writingOutputs.id))
    .where(and(eq(topicTaskLinks.ownerId, ownerId), eq(topicTaskLinks.topicId, topicId), eq(writingOutputs.ownerId, ownerId)))
    .orderBy(desc(topicTaskLinks.createdAt));
}
