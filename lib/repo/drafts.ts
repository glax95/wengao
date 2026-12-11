import 'server-only';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { draftAdoptions, messages, chapters, projects } from '@/lib/db/schema';
import { appendDraftToBody } from '@/lib/editor-draft';

/**
 * UX-7.3 草稿采纳仓储：采纳状态持久化在 draft_adoptions，服务端幂等。
 *
 * 幂等键 = (project_id, chapter_id, message_id) 唯一索引：同一草稿对同一章只追加一次；
 * 采纳记录与正文更新在同一事务内完成，失败整批回滚，不留「正文变了但没记录」。
 * 老草稿无 target_chapter_id 时不会被自动绑定：调用方必须先显式给出目标章节。
 */

async function ownsChapter(ownerId: string, projectId: string, chapterId: string): Promise<boolean> {
  const rows = await db
    .select({ id: chapters.id })
    .from(chapters)
    .innerJoin(projects, eq(chapters.projectId, projects.id))
    .where(and(eq(chapters.id, chapterId), eq(chapters.projectId, projectId), eq(projects.ownerId, ownerId)))
    .limit(1);
  return rows.length > 0;
}

export type AdoptResult =
  | { ok: true; already: boolean; body: string }
  | { ok: false; reason: string };

/**
 * 采纳一条草稿到指定章节正文末尾。
 * - 校验作者/项目/章节归属，且消息必须是本项目的 writing-editor 带 trace 草稿；
 * - 事务内先占唯一键：冲突即已采纳，直接返回当前正文，不重复追加；
 * - 未冲突则追加正文并把草稿归属写回消息（若原本未分配）。
 */
export async function adoptDraftToChapter(input: {
  ownerId: string;
  projectId: string;
  chapterId: string;
  messageId: string;
  /** 请求级幂等键，记录进采纳行便于追溯；同一草稿重复请求由唯一键兜底 */
  dedupeKey?: string;
}): Promise<AdoptResult> {
  const { ownerId, projectId, chapterId, messageId } = input;
  if (!(await ownsChapter(ownerId, projectId, chapterId))) return { ok: false, reason: '找不到这本稿子的章节' };

  const msgRows = await db
    .select()
    .from(messages)
    .where(and(eq(messages.id, messageId), eq(messages.projectId, projectId), eq(messages.ownerId, ownerId)))
    .limit(1);
  const msg = msgRows[0];
  if (!msg || msg.agentRole !== 'writing-editor' || msg.source !== 'ai' || msg.trace.length === 0) {
    return { ok: false, reason: '这不是一条可溯源的本稿 AI 草稿' };
  }
  // 草稿归属：已分配给别的章节就不允许在当前章采纳，防串稿。
  if (msg.targetChapterId && msg.targetChapterId !== chapterId) {
    return { ok: false, reason: '这条草稿已归属其他章节' };
  }

  return db.transaction(async (tx) => {
    // 先占唯一键；returning 为空表示已被采纳（并发只一个成功）。
    const inserted = await tx
      .insert(draftAdoptions)
      .values({
        ownerId,
        projectId,
        chapterId,
        messageId,
        dedupeKey: input.dedupeKey ?? '',
      })
      .onConflictDoNothing()
      .returning({ id: draftAdoptions.id });

    const chRows = await tx.select().from(chapters).where(eq(chapters.id, chapterId)).limit(1);
    const chapter = chRows[0];
    if (!chapter) return { ok: false, reason: '章节不存在' };

    if (inserted.length === 0) {
      return { ok: true, already: true, body: chapter.body };
    }
    const body = appendDraftToBody(chapter.body, msg.content);
    await tx.update(chapters).set({ body, updatedAt: new Date() }).where(eq(chapters.id, chapterId));
    await tx.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, projectId));
    await tx.update(messages).set({ targetChapterId: chapterId }).where(eq(messages.id, messageId));
    return { ok: true, already: false, body };
  });
}

/** 一次性读取多条草稿的已采纳状态（供页面批量回传客户端）。 */
export async function listAdoptedIdsForMessages(
  ownerId: string,
  projectId: string,
  chapterId: string,
  messageIds: string[],
): Promise<string[]> {
  if (messageIds.length === 0) return [];
  const rows = await db
    .select({ messageId: draftAdoptions.messageId })
    .from(draftAdoptions)
    .where(and(
      eq(draftAdoptions.ownerId, ownerId),
      eq(draftAdoptions.projectId, projectId),
      eq(draftAdoptions.chapterId, chapterId),
      inArray(draftAdoptions.messageId, messageIds),
    ));
  return rows.map((r) => r.messageId);
}
