import 'server-only';
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, ne, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  audits,
  chapterVersions,
  chapters,
  interviews,
  outlineProposals,
  projects,
  users,
  type AuditRow,
  type ChapterRow,
  type InterviewRow,
  type OutlineProposalRow,
  type ProjectRow,
} from '@/lib/db/schema';
import type { StandardAuditItem } from '@/lib/standard/rules';
import { checkChapter } from '@/lib/standard/gates';
import { enabledRulesByProject } from '@/lib/repo/rules';
import type { DeleteResult } from '@/lib/repo/project-lifecycle';

/**
 * 数据访问层。所有函数第一个参数都是 ownerId，且每条查询都带归属条件。
 * 页面与 Server Action 只调这里，不直接拼 SQL——归属校验只有一处，不会漏。
 */

/**
 * 大纲确认路径上可安全展示给作者的业务校验错误。
 * Server Action 只把这个类的 message 透传到页面，其余异常一律记日志并回通用文案，
 * 避免数据库连接串、SQL 片段等内部信息外泄。
 */
export class OutlineValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OutlineValidationError';
  }
}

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

/**
 * 按章号取一本书的全部章节。
 * P8.8：ownerId 第一参数，通过 join projects 在 SQL 同句带双条件；跨 owner 返回空数组，不靠调用方自觉。
 */
export async function getChapters(ownerId: string, projectId: string): Promise<ChapterRow[]> {
  return db
    .select({ chapter: chapters })
    .from(chapters)
    .innerJoin(projects, eq(chapters.projectId, projects.id))
    .where(and(eq(chapters.projectId, projectId), eq(projects.ownerId, ownerId)))
    .orderBy(asc(chapters.idx))
    .then((rows) => rows.map((r) => r.chapter));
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

/**
 * 删一本书及其全部项目作用域数据。
 * P8.4：委托统一级联仓储（单事务、先子后父、运行中任务拒绝、最小审计）。
 * 返回 DeleteResult 供上层区分「不存在/有运行中任务/成功」，签名向后兼容 void 调用方。
 */
export async function deleteProject(ownerId: string, projectId: string): Promise<DeleteResult> {
  const { deleteProjectCascade } = await import('@/lib/repo/project-lifecycle');
  return deleteProjectCascade(ownerId, projectId);
}

/** 新章接在最后一章后面；章号不跳号。 */
export async function addChapter(ownerId: string, projectId: string, title: string): Promise<ChapterRow> {
  // P8.8：写入前先校验归属，跨 owner 直接拒绝。
  if (!(await assertOwnsProject(ownerId, projectId))) throw new Error('找不到这本稿子');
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
  /** P8.5：可选 CAS 版本号；传了则版本不符时抛错，不静默覆盖 */
  expectedVersion?: number | undefined;
};

/**
 * 改一章，并把所属书的 updatedAt 顶上去。
 * P8.5：事务内 content_version 原子自增 + 写一行版本历史（append-only）；
 * 传 expectedVersion 时带版本号 CAS，冲突抛错由上层提示刷新。
 */
export async function updateChapter(
  ownerId: string,
  chapterId: string,
  patch: ChapterPatch,
): Promise<void> {
  const found = await getChapter(ownerId, chapterId);
  if (!found) return;
  const { expectedVersion, ...content } = patch;
  const hasContent = Object.values(content).some((v) => v !== undefined);
  await db.transaction(async (tx) => {
    const [current] = await tx.select().from(chapters).where(eq(chapters.id, chapterId)).limit(1);
    if (!current) return;
    if (expectedVersion !== undefined && current.contentVersion !== expectedVersion) {
      throw new Error('章节已被其他修改更新，请刷新后重试');
    }
    const nextVersion = current.contentVersion + 1;
    const conditions = [eq(chapters.id, chapterId)];
    if (expectedVersion !== undefined) conditions.push(eq(chapters.contentVersion, expectedVersion));
    const updated = await tx
      .update(chapters)
      .set({ ...content, contentVersion: nextVersion, updatedAt: new Date() })
      .where(and(...conditions))
      .returning();
    if (!updated[0]) throw new Error('章节已被其他修改更新，请刷新后重试');
    if (hasContent) {
      const merged = { ...current, ...content };
      await tx.insert(chapterVersions).values({
        ownerId,
        projectId: found.project.id,
        chapterId,
        contentVersion: nextVersion,
        title: merged.title,
        claim: merged.claim,
        body: merged.body,
        gap: merged.gap,
        changeKind: 'save',
      });
    }
    await tx.update(projects).set({ updatedAt: new Date() }).where(eq(projects.id, found.project.id));
  });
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

/** 列出一本书已收的素材，最近的在前（P8.8：join projects 带 owner 归属）。 */
export async function listInterviews(ownerId: string, projectId: string): Promise<InterviewRow[]> {
  return db
    .select({ row: interviews })
    .from(interviews)
    .innerJoin(projects, eq(interviews.projectId, projects.id))
    .where(and(eq(interviews.projectId, projectId), eq(projects.ownerId, ownerId)))
    .orderBy(desc(interviews.createdAt))
    .then((rows) => rows.map((r) => r.row));
}

/** 存一条素材：作者原话原样入库，不做任何改写（P8.8：写入前校验归属）。 */
export async function addInterview(input: {
  ownerId: string;
  projectId: string;
  chapterId?: string | null | undefined;
  tag: string;
  question: string;
  answer: string;
}): Promise<InterviewRow> {
  if (!(await assertOwnsProject(input.ownerId, input.projectId))) throw new Error('找不到这本稿子');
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
export async function listAudits(ownerId: string, projectId: string): Promise<AuditRow[]> {
  return db
    .select({ row: audits })
    .from(audits)
    .innerJoin(projects, eq(audits.projectId, projects.id))
    .where(and(eq(audits.projectId, projectId), eq(projects.ownerId, ownerId)))
    .orderBy(desc(audits.createdAt))
    .limit(20)
    .then((rows) => rows.map((r) => r.row));
}

/** 存一次审校判定；未过项照写，不粉饰（P8.8：写入前校验归属）。 */
export async function addAudit(input: {
  ownerId: string;
  projectId: string;
  items: StandardAuditItem[];
  summary: string;
}): Promise<AuditRow> {
  if (!(await assertOwnsProject(input.ownerId, input.projectId))) throw new Error('找不到这本稿子');
  const rows = await db
    .insert(audits)
    .values({ projectId: input.projectId, items: input.items, summary: input.summary })
    .returning();
  const row = rows[0];
  if (!row) throw new Error('保存审校失败：数据库没有返回记录');
  return row;
}

/** 一本书的规模：章数与总字数，工作台与导出都用它。 */
export async function bookStats(ownerId: string, projectId: string): Promise<{ chapterCount: number; hanCount: number }> {
  const rows = await db
    .select({ body: chapters.body, claim: chapters.claim })
    .from(chapters)
    .innerJoin(projects, eq(chapters.projectId, projects.id))
    .where(and(eq(chapters.projectId, projectId), eq(projects.ownerId, ownerId)));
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

/* ------------------------------------------------------------------ *
 * P7 大纲落地：AI 提议 → 作者确认 → 正式章节
 * ------------------------------------------------------------------ */

/** 确认后的章节：sourceRef 指回思想对象 id，是重复确认的幂等键。 */
export type OutlineChapterInput = {
  sourceRef: string;
  title: string;
  claim: string;
  gap: string;
  idx: number;
};

export type OutlineFramework = { name: string; parts: string[] };

type RawOutlineChapter = {
  sourceRef?: unknown;
  sourceRefs?: unknown;
  title?: unknown;
  claim?: unknown;
  gap?: unknown;
  idx?: unknown;
};

/**
 * 提议与页面回传的章节形状统一归一。
 * 兼容 sourceRefs（复数）与小数/字符串章号；用户改过的文案以回传值为准。
 */
export function normalizeOutlineChapters(input: unknown): OutlineChapterInput[] {
  if (!Array.isArray(input)) return [];
  return input.map((raw, i) => {
    const item = (raw ?? {}) as RawOutlineChapter;
    const refs = Array.isArray(item.sourceRefs)
      ? item.sourceRefs.filter((r): r is string => typeof r === 'string' && r.length > 0)
      : [];
    const sourceRef = String(item.sourceRef ?? refs[0] ?? '').trim();
    const parsedIdx = Number(item.idx);
    const idx = Number.isInteger(parsedIdx) && parsedIdx > 0 ? parsedIdx : i + 1;
    return {
      sourceRef,
      title: String(item.title ?? '').slice(0, 60),
      claim: String(item.claim ?? '').slice(0, 300),
      gap: String(item.gap ?? '').slice(0, 400),
      idx,
    };
  });
}

/**
 * 章节主键由 projectId + sourceRef 确定性生成：重复确认走 onConflictDoUpdate，
 * 不另加列就能把「sourceRef → 已建章节」的映射长期保存，用户改标题/论点也不重复建。
 */
function stableChapterId(projectId: string, sourceRef: string): string {
  const hex = createHash('sha256').update(`${projectId}\u0000${sourceRef}`).digest('hex').slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** 最新一轮大纲提议（旧提议保留可查，只取最新一行作确认依据）。 */
export async function getLatestOutlineProposal(
  ownerId: string,
  projectId: string,
): Promise<OutlineProposalRow | null> {
  const owned = await getProject(ownerId, projectId);
  if (!owned) return null;
  const rows = await db
    .select()
    .from(outlineProposals)
    .where(and(eq(outlineProposals.projectId, projectId), eq(outlineProposals.ownerId, ownerId)))
    .orderBy(desc(outlineProposals.createdAt))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * 把确认后的大纲落成正式章节。整批在一个事务内：
 * 1) 现存章节 idx 临时偏移到高位（10000+idx，按 idx 降序写，避撞唯一键）；
 * 2) 按 sourceRef 确定性 id 逐个 upsert 到确认后的 idx；
 * 3) 删除未 reused 的高位临时章。任何一步失败整体回滚，不留半截章节。
 */
export async function applyOutlineChapters(
  ownerId: string,
  projectId: string,
  confirmedChapters: OutlineChapterInput[],
  framework?: OutlineFramework | undefined,
): Promise<void> {
  const owned = await getProject(ownerId, projectId);
  if (!owned) throw new OutlineValidationError('找不到这本稿子');
  const list = normalizeOutlineChapters(confirmedChapters);
  if (list.length === 0) throw new OutlineValidationError('大纲为空，未生成章节');

  await db.transaction(async (tx) => {
    const existing = await tx
      .select()
      .from(chapters)
      .where(eq(chapters.projectId, projectId))
      .orderBy(desc(chapters.idx));
    const maxIdx = Math.max(0, ...existing.map((c) => c.idx), ...list.map((c) => c.idx));
    const highBase = Math.max(10000, maxIdx + 1000);

    // 两阶段第一步：全部挪到高位，腾出 1..n 的真实槽位。
    for (const row of existing) {
      await tx.update(chapters).set({ idx: highBase + row.idx }).where(eq(chapters.id, row.id));
    }

    // 第二步：按 sourceRef 匹配旧章或建新章。重复确认覆盖同一行，不重复建。
    for (const item of list) {
      const id = stableChapterId(projectId, item.sourceRef || `manual:${item.idx}`);
      const values = {
        projectId,
        idx: item.idx,
        title: item.title,
        claim: item.claim,
        gap: item.gap,
      };
      await tx
        .insert(chapters)
        .values({ id, ...values })
        .onConflictDoUpdate({ target: chapters.id, set: { ...values, updatedAt: new Date() } });
    }

    // 第三步：清掉没被确认章复用的临时高位章。
    // 数据保护：若待删的高位章里有已写正文（body 非空），绝不能静默删除——
    // 抛错让整个事务回滚，要求作者先手动处理，避免"确认大纲"毁掉已写好的内容。
    const orphanWithBody = await tx
      .select({ id: chapters.id, title: chapters.title })
      .from(chapters)
      .where(and(eq(chapters.projectId, projectId), gte(chapters.idx, highBase), ne(chapters.body, '')));
    if (orphanWithBody.length > 0) {
      const titles = orphanWithBody.slice(0, 3).map((c) => c.title || '未命名').join('、');
      throw new OutlineValidationError(
        `有 ${orphanWithBody.length} 章已写正文但不在新大纲里（${titles}${orphanWithBody.length > 3 ? '…' : ''}），请先保存或删除它们再确认大纲，未作任何改动。`,
      );
    }
    await tx.delete(chapters).where(and(eq(chapters.projectId, projectId), gte(chapters.idx, highBase)));

    const projectPatch: Partial<ProjectRow> & { updatedAt: Date } = { updatedAt: new Date() };
    if (framework) {
      projectPatch.frameworkName = String(framework.name ?? '').slice(0, 60);
      projectPatch.frameworkParts = (framework.parts ?? []).slice(0, 12).map((p) => String(p).slice(0, 60));
    }
    await tx
      .update(projects)
      .set(projectPatch)
      .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)));
  });
}

/**
 * 确认大纲的完整落库路径：先核对最新提议存在且非空，再回写框架并建章。
 * 由 Server Action 调用；回归脚本也直接调它验证同一个闭环。
 */
export async function confirmOutlineProposal(
  ownerId: string,
  projectId: string,
  chapters: OutlineChapterInput[],
  framework: OutlineFramework,
): Promise<void> {
  const owned = await getProject(ownerId, projectId);
  if (!owned) throw new OutlineValidationError('找不到这本稿子');
  const proposal = await getLatestOutlineProposal(ownerId, projectId);
  if (!proposal) throw new OutlineValidationError('还没有可确认的大纲提议');
  const proposed = normalizeOutlineChapters(proposal.chapters);
  if (proposed.length === 0) throw new OutlineValidationError('大纲提议为空，未生成章节');
  const list = normalizeOutlineChapters(chapters);
  if (list.length === 0) throw new OutlineValidationError('没有可生成的章节，请检查大纲');

  // 只能确认提议里出现过的思想对象；用户可改文案与顺序，不能凭空塞来源、塞子集或塞重复。
  const allowed = new Set(proposed.map((c) => c.sourceRef).filter(Boolean));
  const seen = new Set<string>();
  for (const item of list) {
    // 每条都必须带非空 sourceRef 且属于本轮提议——空 sourceRef 不再被跳过，
    // 否则客户端可塞 `manual:${idx}` 凭空造章，或只提交子集借 applyOutlineChapters 删光其余章。
    if (!item.sourceRef || !allowed.has(item.sourceRef)) {
      throw new OutlineValidationError('章节来源不在当前大纲提议中');
    }
    if (seen.has(item.sourceRef)) throw new OutlineValidationError('同一思想对象不能生成多章');
    seen.add(item.sourceRef);
  }
  // 提交必须覆盖提议里的每条来源，不接受选择性提交部分章节来删掉其它章。
  for (const ref of allowed) {
    if (!seen.has(ref)) throw new OutlineValidationError('大纲章节不完整，不能只确认其中一部分');
  }
  // 章号唯一且为正整数：表单可手填重复/越界章号。在仓储层先按业务错误回显，
  // 不让 (project_id, idx) 数据库唯一键异常冒到页面变成「稍后重试」。
  const idxs = new Set<number>();
  for (const item of list) {
    if (!Number.isInteger(item.idx) || item.idx < 1 || item.idx > 9999) {
      throw new OutlineValidationError('章号必须是 1–9999 的整数');
    }
    if (idxs.has(item.idx)) throw new OutlineValidationError('章号不能重复，请检查后再确认');
    idxs.add(item.idx);
  }
  await applyOutlineChapters(ownerId, projectId, list, framework);
}
