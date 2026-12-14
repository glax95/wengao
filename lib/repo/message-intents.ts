import 'server-only';
import { db } from '@/lib/db/client';
import { messageIntents } from '@/lib/db/schema';
import { assertOwnsProject } from '@/lib/repo/writing';
import type { MessageIntentResult } from '@/lib/agent/message-intents';

/**
 * P14.1 意图审计仓储。
 * 派生数据：只新增，不更新、不删除；任何失败都不能影响主对话。
 * 与消息一样强制 owner/project 归属校验，防止跨书写入审计行。
 */
export async function saveMessageIntent(input: {
  ownerId: string;
  projectId: string;
  messageId: string;
  result: MessageIntentResult;
  classifier?: string;
}): Promise<void> {
  if (!(await assertOwnsProject(input.ownerId, input.projectId))) throw new Error('找不到这本稿子');
  await db.insert(messageIntents).values({
    messageId: input.messageId,
    ownerId: input.ownerId,
    projectId: input.projectId,
    primaryIntent: input.result.primaryIntent,
    intents: input.result.intents,
    ...(input.result.controlAction ? { controlAction: input.result.controlAction } : {}),
    shouldExtract: input.result.shouldExtractContent,
    shouldCreateCandidate: input.result.shouldCreateIdeaCandidate,
    contentText: input.result.contentText,
    classifier: input.classifier ?? 'deterministic-p14.1-v1',
  }).onConflictDoNothing();
}
