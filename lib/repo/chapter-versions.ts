import 'server-only';
import { and, asc, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  chapterVersions,
  chapters,
  projects,
  type ChapterRow,
  type ChapterVersionRow,
} from '@/lib/db/schema';

/**
 * P8.5 章节版本历史与并发保护。
 * - 每次内容变更：事务内 CAS（带 expectedVersion）+ content_version 原子自增 + 写一行历史；
 * - 恢复历史不是回滚：以新版本号再写一行，旧版本全部保留；
 * - 归属校验：chapterId 必须属于 owner 的 project。
 */

export type ChapterContent = {
  title?: string;
  claim?: string;
  body?: string;
  gap?: string;
};

export type VersionedUpdateResult =
  | { ok: true; chapter: ChapterRow; version: number }
  | { ok: false; reason: 'not-found' | 'conflict' };

async function ownsChapter(ownerId: string, projectId: string, chapterId: string): Promise<boolean> {
  const rows = await db
    .select({ id: chapters.id })
    .from(chapters)
    .innerJoin(projects, eq(chapters.projectId, projects.id))
    .where(and(
      eq(chapters.id, chapterId),
      eq(chapters.projectId, projectId),
      eq(projects.ownerId, ownerId),
    ))
    .limit(1);
  return rows.length > 0;
}

/**
 * 带 CAS 的内容更新。expectedVersion 必须是调用方读到的 content_version；
 * 不一致返回 conflict，绝不静默覆盖别人的改动。
 * 不传 expectedVersion 时退化为无 CAS 更新（兼容老调用方），但仍写版本历史。
 */
export async function updateChapterVersioned(input: {
  ownerId: string;
  projectId: string;
  chapterId: string;
  patch: ChapterContent;
  expectedVersion?: number;
  changeKind?: string;
}): Promise<VersionedUpdateResult> {
  if (!(await ownsChapter(input.ownerId, input.projectId, input.chapterId))) {
    return { ok: false, reason: 'not-found' };
  }
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(chapters).where(eq(chapters.id, input.chapterId)).limit(1);
    if (!current) return { ok: false, reason: 'not-found' };
    if (input.expectedVersion !== undefined && current.contentVersion !== input.expectedVersion) {
      return { ok: false, reason: 'conflict' };
    }
    const nextVersion = current.contentVersion + 1;
    const merged: ChapterRow = {
      ...current,
      ...input.patch,
      contentVersion: nextVersion,
      updatedAt: new Date(),
    };
    // CAS：带版本号条件，并发下第二个请求期待的旧版本不再匹配 → 0 行 → conflict。
    const conditions = [eq(chapters.id, input.chapterId)];
    if (input.expectedVersion !== undefined) conditions.push(eq(chapters.contentVersion, input.expectedVersion));
    const updated = await tx
      .update(chapters)
      .set({ ...input.patch, contentVersion: nextVersion, updatedAt: new Date() })
      .where(and(...conditions))
      .returning();
    if (!updated[0]) return { ok: false, reason: 'conflict' };

    await tx.insert(chapterVersions).values({
      ownerId: input.ownerId,
      projectId: input.projectId,
      chapterId: input.chapterId,
      contentVersion: nextVersion,
      title: merged.title,
      claim: merged.claim,
      body: merged.body,
      gap: merged.gap,
      changeKind: input.changeKind ?? 'save',
    });
    await tx.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, input.projectId));
    return { ok: true, chapter: updated[0], version: nextVersion };
  });
}

/** 列出某章的全部历史版本，按版本号升序；旧版本永不删。 */
export async function listChapterVersions(
  ownerId: string,
  projectId: string,
  chapterId: string,
): Promise<ChapterVersionRow[]> {
  if (!(await ownsChapter(ownerId, projectId, chapterId))) return [];
  return db
    .select()
    .from(chapterVersions)
    .where(and(
      eq(chapterVersions.ownerId, ownerId),
      eq(chapterVersions.projectId, projectId),
      eq(chapterVersions.chapterId, chapterId),
    ))
    .orderBy(asc(chapterVersions.contentVersion));
}

/**
 * 恢复某一历史版本到当前正文：不是回滚，而是把历史内容作为新版本再写一行。
 * 目标版本必须存在且属于本章，否则拒绝；恢复后可在历史里看到 restore 来源。
 */
export async function restoreChapterVersion(input: {
  ownerId: string;
  projectId: string;
  chapterId: string;
  targetVersion: number;
}): Promise<VersionedUpdateResult> {
  if (!(await ownsChapter(input.ownerId, input.projectId, input.chapterId))) {
    return { ok: false, reason: 'not-found' };
  }
  const [targetRows, currentRows] = await Promise.all([
    db.select().from(chapterVersions).where(and(
      eq(chapterVersions.chapterId, input.chapterId),
      eq(chapterVersions.contentVersion, input.targetVersion),
    )).limit(1),
    db.select().from(chapters).where(eq(chapters.id, input.chapterId)).limit(1),
  ]);
  const target = targetRows[0];
  const current = currentRows[0];
  if (!target || !current) return { ok: false, reason: 'not-found' };
  return updateChapterVersioned({
    ownerId: input.ownerId,
    projectId: input.projectId,
    chapterId: input.chapterId,
    patch: { title: target.title, claim: target.claim, body: target.body, gap: target.gap },
    expectedVersion: current.contentVersion,
    changeKind: `restore:v${input.targetVersion}`,
  });
}
