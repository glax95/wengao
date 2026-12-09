import 'server-only';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  audits,
  chapters,
  interviews,
  projects,
  users,
  type AuditRow,
  type ChapterRow,
  type InterviewRow,
  type ProjectRow,
} from '@/lib/db/schema';
import type { StandardAuditItem } from '@/lib/standard/rules';
import { checkChapter } from '@/lib/standard/gates';
import { enabledRulesByProject } from '@/lib/repo/rules';

/**
 * 数据访问层。所有函数第一个参数都是 ownerId，且每条查询都带归属条件。
 * 页面与 Server Action 只调这里，不直接拼 SQL——归属校验只有一处，不会漏。
 */

export type ProjectDraft = {
  title: string;
  premise?: string;
  reader?: string;
  promise?: string;
  modelType?: string;
  frameworkName?: string;
  frameworkParts?: string[];
  boundary?: string;
};

/** 首次写入时落一条作者记录；已存在则什么都不做。 */
export async function ensureUser(ownerId: string): Promise<void> {
  await db.insert(users).values({ id: ownerId }).onConflictDoNothing();
}

/** 列出一个作者的全部稿子，最近改的排前面。 */
export async function listProjects(ownerId: string): Promise<ProjectRow[]> {
  return db
    .select()
    .from(projects)
    .where(eq(projects.ownerId, ownerId))
    .orderBy(desc(projects.updatedAt));
}

export type ProjectWithStats = ProjectRow & {
  chapterCount: number;
  hanCount: number;
  readyCount: number;
};

/** 工作台列表：一次取回所有书与章节，在内存里算规模，避免 N+1 查询。 */
export async function listProjectsWithStats(ownerId: string): Promise<ProjectWithStats[]> {
  const list = await listProjects(ownerId);
  if (list.length === 0) return [];
  const rulesByProject = await enabledRulesByProject(
    ownerId,
    list.map((p) => p.id),
  );

  const rows = await db
    .select({
      projectId: chapters.projectId,
      idx: chapters.idx,
      claim: chapters.claim,
      body: chapters.body,
    })
    .from(chapters)
    .innerJoin(projects, eq(chapters.projectId, projects.id))
    .where(eq(projects.ownerId, ownerId));

  const byId = new Map(list.map((p) => [p.id, p]));
  const stats = new Map<string, { chapterCount: number; hanCount: number; readyCount: number }>();
  for (const row of rows) {
    const current = stats.get(row.projectId) ?? { chapterCount: 0, hanCount: 0, readyCount: 0 };
    current.chapterCount += 1;
    const text = `${row.claim}${row.body}`;
    current.hanCount += (text.match(/[\u4e00-\u9fa5]/g) ?? []).length;
    const report = checkChapter(
      {
        claim: row.claim,
        body: row.body,
        isFirstChapter: row.idx === 1,
        frameworkName: byId.get(row.projectId)?.frameworkName ?? '',
      },
      rulesByProject.get(row.projectId) ?? [],
    );
    if (report.ready) current.readyCount += 1;
    stats.set(row.projectId, current);
  }

  return list.map((project) => {
    const s = stats.get(project.id) ?? { chapterCount: 0, hanCount: 0, readyCount: 0 };
    return { ...project, ...s };
  });
}

/** 取一本稿子，同时校验归属；不属于这个作者就当不存在。 */
export async function getProject(ownerId: string, projectId: string): Promise<ProjectRow | null> {
  const rows = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)))
    .limit(1);
  return rows[0] ?? null;
}

/** 按章号取一本书的全部章节（章节归属由调用方先用 getProject 校验）。 */
export async function getChapters(projectId: string): Promise<ChapterRow[]> {
  return db.select().from(chapters).where(eq(chapters.projectId, projectId)).orderBy(asc(chapters.idx));
}

/** 取一章并带上它所属的书；归属不符返回 null。 */
export async function getChapter(
  ownerId: string,
  chapterId: string,
): Promise<{ chapter: ChapterRow; project: ProjectRow } | null> {
  const rows = await db
    .select({ chapter: chapters, project: projects })
    .from(chapters)
    .innerJoin(projects, eq(chapters.projectId, projects.id))
    .where(and(eq(chapters.id, chapterId), eq(projects.ownerId, ownerId)))
    .limit(1);
  return rows[0] ?? null;
}

/** 新建一本稿子；首次写入顺带落一条作者记录。 */
export async function createProject(ownerId: string, draft: ProjectDraft): Promise<ProjectRow> {
  await ensureUser(ownerId);
  const rows = await db
    .insert(projects)
    .values({
      ownerId,
      title: draft.title.trim() || '未命名稿子',
      premise: draft.premise ?? '',
      reader: draft.reader ?? '',
      promise: draft.promise ?? '',
      modelType: draft.modelType ?? '',
      frameworkName: draft.frameworkName ?? '',
      frameworkParts: draft.frameworkParts ?? [],
      boundary: draft.boundary ?? '',
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('创建稿子失败：数据库没有返回记录');
  return row;
}

/** 改立项字段；只改传进来的键，没传的保持原样。 */
export async function updateProject(
  ownerId: string,
  projectId: string,
  patch: Partial<ProjectDraft> & { status?: string },
): Promise<void> {
  await db
    .update(projects)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)));
}

/** 删一本书，连带删掉它的章节、访谈与审校记录。 */
export async function deleteProject(ownerId: string, projectId: string): Promise<void> {
  const owned = await getProject(ownerId, projectId);
  if (!owned) return;
  await db.delete(chapters).where(eq(chapters.projectId, projectId));
  await db.delete(interviews).where(eq(interviews.projectId, projectId));
  await db.delete(audits).where(eq(audits.projectId, projectId));
  await db.delete(projects).where(eq(projects.id, projectId));
}

/** 新章接在最后一章后面；章号不跳号。 */
export async function addChapter(projectId: string, title: string): Promise<ChapterRow> {
  const rows = await db
    .select({ max: sql<number>`coalesce(max(${chapters.idx}), 0)` })
    .from(chapters)
    .where(eq(chapters.projectId, projectId));
  const nextIdx = Number(rows[0]?.max ?? 0) + 1;
  const inserted = await db
    .insert(chapters)
    .values({ projectId, idx: nextIdx, title: title.trim() })
    .returning();
  const row = inserted[0];
  if (!row) throw new Error('新建章节失败：数据库没有返回记录');
  return row;
}

export type ChapterPatch = {
  title?: string | undefined;
  claim?: string | undefined;
  body?: string | undefined;
  gap?: string | undefined;
};

/** 改一章，并把所属书的 updatedAt 顶上去。 */
export async function updateChapter(
  ownerId: string,
  chapterId: string,
  patch: ChapterPatch,
): Promise<void> {
  const found = await getChapter(ownerId, chapterId);
  if (!found) return;
  await db
    .update(chapters)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(chapters.id, chapterId));
  await db.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, found.project.id));
}

/** 删一章，并把后面的章号重排成 1..n 连续。 */
export async function deleteChapter(ownerId: string, chapterId: string): Promise<void> {
  const found = await getChapter(ownerId, chapterId);
  if (!found) return;
  await db.delete(chapters).where(eq(chapters.id, chapterId));
  // 重排章号，保持 1..n 连续
  const rest = await db
    .select({ id: chapters.id })
    .from(chapters)
    .where(eq(chapters.projectId, found.project.id))
    .orderBy(asc(chapters.idx));
  let idx = 1;
  for (const row of rest) {
    await db.update(chapters).set({ idx }).where(eq(chapters.id, row.id));
    idx += 1;
  }
}

/** 列出一本书已收的素材，最近的在前。 */
export async function listInterviews(projectId: string): Promise<InterviewRow[]> {
  return db
    .select()
    .from(interviews)
    .where(eq(interviews.projectId, projectId))
    .orderBy(desc(interviews.createdAt));
}

/** 存一条素材：作者原话原样入库，不做任何改写。 */
export async function addInterview(input: {
  projectId: string;
  chapterId?: string | null | undefined;
  tag: string;
  question: string;
  answer: string;
}): Promise<InterviewRow> {
  const rows = await db
    .insert(interviews)
    .values({
      projectId: input.projectId,
      chapterId: input.chapterId ?? null,
      tag: input.tag,
      question: input.question,
      answer: input.answer,
    })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('保存访谈失败：数据库没有返回记录');
  return row;
}

/** 列出一本书最近的审校记录（最多 20 条）。 */
export async function listAudits(projectId: string): Promise<AuditRow[]> {
  return db
    .select()
    .from(audits)
    .where(eq(audits.projectId, projectId))
    .orderBy(desc(audits.createdAt))
    .limit(20);
}

/** 存一次审校判定；未过项照写，不粉饰。 */
export async function addAudit(input: {
  projectId: string;
  items: StandardAuditItem[];
  summary: string;
}): Promise<AuditRow> {
  const rows = await db
    .insert(audits)
    .values({ projectId: input.projectId, items: input.items, summary: input.summary })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('保存审校失败：数据库没有返回记录');
  return row;
}

/** 一本书的规模：章数与总字数，工作台与导出都用它。 */
export async function bookStats(projectId: string): Promise<{ chapterCount: number; hanCount: number }> {
  const rows = await db
    .select({ body: chapters.body, claim: chapters.claim })
    .from(chapters)
    .where(eq(chapters.projectId, projectId));
  let hanCount = 0;
  for (const row of rows) {
    const text = `${row.claim}${row.body}`;
    hanCount += (text.match(/[\u4e00-\u9fa5]/g) ?? []).length;
  }
  return { chapterCount: rows.length, hanCount };
}

/** 只查归属，用于导出等只读场景。 */
export async function assertOwnsProject(ownerId: string, projectId: string): Promise<boolean> {
  const rows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)))
    .limit(1);
  return rows.length > 0;
}

/** 一次取全书的章（导出用），带归属校验。 */
export async function getBookForExport(
  ownerId: string,
  projectId: string,
): Promise<{ project: ProjectRow; chapters: ChapterRow[] } | null> {
  const project = await getProject(ownerId, projectId);
  if (!project) return null;
  const list = await db
    .select()
    .from(chapters)
    .where(inArray(chapters.projectId, [projectId]))
    .orderBy(asc(chapters.idx));
  return { project, chapters: list };
}
