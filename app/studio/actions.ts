'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import {
  addAudit,
  addChapter,
  addInterview,
  assertOwnsProject,
  createProject,
  deleteChapter,
  deleteProject,
  getBookForExport,
  updateChapter,
  updateProject,
} from '@/lib/repo/writing';
import {
  addChapterSchema,
  chapterPatchSchema,
  interviewInputSchema,
  projectDraftSchema,
} from '@/lib/validations/writing';
import { auditBook, auditSummary } from '@/lib/standard/audit';
import { checkChapter } from '@/lib/standard/gates';

export type ActionResult = { ok: boolean; message: string };

/** 立项：一次提交全部字段，缺的留空，回头再补。 */
export async function createProjectAction(formData: FormData): Promise<void> {
  const ownerId = await requireOwnerId();
  const parts = [1, 2, 3, 4, 5].map((i) => String(formData.get(`part${i}`) ?? '').trim());

  const parsed = projectDraftSchema.safeParse({
    title: String(formData.get('title') ?? ''),
    premise: String(formData.get('premise') ?? ''),
    reader: String(formData.get('reader') ?? ''),
    promise: String(formData.get('promise') ?? ''),
    modelType: String(formData.get('modelType') ?? ''),
    frameworkName: String(formData.get('frameworkName') ?? ''),
    frameworkParts: parts,
    boundary: String(formData.get('boundary') ?? ''),
  });

  if (!parsed.success) {
    redirect('/studio/new?error=1');
  }

  const project = await createProject(ownerId, parsed.data);
  revalidatePath('/studio');
  redirect(`/studio/${project.id}/setup`);
}

/** 立项页的保存：允许分次填，不强制一次填完。 */
export async function saveProjectAction(projectId: string, formData: FormData): Promise<void> {
  const ownerId = await requireOwnerId();
  const parts = [1, 2, 3, 4, 5].map((i) => String(formData.get(`part${i}`) ?? '').trim());
  const parsed = projectDraftSchema.safeParse({
    title: String(formData.get('title') ?? ''),
    premise: String(formData.get('premise') ?? ''),
    reader: String(formData.get('reader') ?? ''),
    promise: String(formData.get('promise') ?? ''),
    modelType: String(formData.get('modelType') ?? ''),
    frameworkName: String(formData.get('frameworkName') ?? ''),
    frameworkParts: parts,
    boundary: String(formData.get('boundary') ?? ''),
  });
  if (!parsed.success) return;
  await updateProject(ownerId, projectId, parsed.data);
  revalidatePath(`/studio/${projectId}`);
  revalidatePath(`/studio/${projectId}/setup`);
}

/** 章纲页「加一章」：表单提交版本，直接接在 <form action> 上。 */
export async function addChapterFormAction(projectId: string, formData: FormData): Promise<void> {
  const ownerId = await requireOwnerId();
  if (!(await assertOwnsProject(ownerId, projectId))) return;
  const title = String(formData.get('title') ?? '').trim();
  const parsed = addChapterSchema.safeParse({ projectId, title });
  if (!parsed.success) return;
  await addChapter(parsed.data.projectId, parsed.data.title);
  revalidatePath(`/studio/${projectId}/outline`);
  revalidatePath(`/studio/${projectId}`);
}

/** 章纲：加一章。标题留空也行，之后在编辑器里补。 */
export async function addChapterAction(projectId: string, title: string): Promise<ActionResult> {
  const ownerId = await requireOwnerId();
  if (!(await assertOwnsProject(ownerId, projectId))) return { ok: false, message: '找不到这本稿子' };
  const parsed = addChapterSchema.safeParse({ projectId, title });
  if (!parsed.success) return { ok: false, message: '章节信息不合法' };
  const chapter = await addChapter(parsed.data.projectId, parsed.data.title);
  revalidatePath(`/studio/${projectId}/outline`);
  revalidatePath(`/studio/${projectId}`);
  return { ok: true, message: chapter.id };
}

/** 编辑器自动保存：正文与要点都走这里，服务端再跑一次门禁。 */
export async function saveChapterAction(
  chapterId: string,
  patch: unknown,
): Promise<ActionResult & { failCount?: number }> {
  const ownerId = await requireOwnerId();
  const parsed = chapterPatchSchema.safeParse(patch);
  if (!parsed.success) return { ok: false, message: '内容不合法' };

  await updateChapter(ownerId, chapterId, parsed.data);

  if (typeof parsed.data.body === 'string' || typeof parsed.data.claim === 'string') {
    const report = checkChapter({
      claim: parsed.data.claim ?? '',
      body: parsed.data.body ?? '',
    });
    return {
      ok: true,
      message: report.failCount === 0 ? '已保存，门禁全过' : `已保存，${report.failCount} 项待修`,
      failCount: report.failCount,
    };
  }
  return { ok: true, message: '已保存' };
}

export async function deleteChapterAction(chapterId: string, projectId: string): Promise<void> {
  const ownerId = await requireOwnerId();
  await deleteChapter(ownerId, chapterId);
  revalidatePath(`/studio/${projectId}/outline`);
  redirect(`/studio/${projectId}/outline`);
}

/** 访谈：作者的原话原样入库，不改写、不润色。 */
export async function saveInterviewAction(input: {
  projectId: string;
  chapterId?: string | null;
  tag: string;
  question: string;
  answer: string;
}): Promise<ActionResult> {
  const ownerId = await requireOwnerId();
  if (!(await assertOwnsProject(ownerId, input.projectId))) {
    return { ok: false, message: '找不到这本稿子' };
  }
  const parsed = interviewInputSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? '内容不合法' };
  }
  await addInterview(parsed.data);
  revalidatePath(`/studio/${input.projectId}/interview`);
  return { ok: true, message: '素材已收下，原话保留' };
}

/** 独立审校：只读判定，把结果落库，未过项照写。 */
export async function runAuditAction(projectId: string): Promise<ActionResult> {
  const ownerId = await requireOwnerId();
  const book = await getBookForExport(ownerId, projectId);
  if (!book) return { ok: false, message: '找不到这本稿子' };

  const items = auditBook(book.project, book.chapters);
  const summary = auditSummary(items);
  await addAudit({ projectId, items, summary });
  revalidatePath(`/studio/${projectId}/audit`);
  revalidatePath(`/studio/${projectId}`);
  return { ok: true, message: summary };
}

/** 审校页的表单版本：结果只落库，不弹提示，页面刷新后自己看结论。 */
export async function runAuditFormAction(projectId: string): Promise<void> {
  await runAuditAction(projectId);
  revalidatePath(`/studio/${projectId}/audit`);
}

export async function deleteProjectAction(projectId: string): Promise<void> {
  const ownerId = await requireOwnerId();
  await deleteProject(ownerId, projectId);
  revalidatePath('/studio');
  redirect('/studio');
}

/** 章纲页的批量保存：每章一行，提交时一次性写回。 */
export async function saveOutlineAction(projectId: string, formData: FormData): Promise<void> {
  const ownerId = await requireOwnerId();
  const book = await getBookForExport(ownerId, projectId);
  if (!book) return;

  for (const chapter of book.chapters) {
    const title = String(formData.get(`title-${chapter.id}`) ?? '').trim();
    const claim = String(formData.get(`claim-${chapter.id}`) ?? '').trim();
    const gap = String(formData.get(`gap-${chapter.id}`) ?? '').trim();
    if (title === chapter.title && claim === chapter.claim && gap === chapter.gap) continue;
    await updateChapter(ownerId, chapter.id, {
      title: title.slice(0, 60),
      claim: claim.slice(0, 300),
      gap: gap.slice(0, 400),
    });
  }
  revalidatePath(`/studio/${projectId}/outline`);
  revalidatePath(`/studio/${projectId}`);
}
