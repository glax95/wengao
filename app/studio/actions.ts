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
  getChapter,
  updateChapter,
  updateProject,
} from '@/lib/repo/writing';
import {
  createCustomRule,
  deleteCustomRule,
  deleteProjectRuleData,
  initializeProjectRules,
  listEnabledRules,
  listRuleJudgments,
  saveRuleJudgment,
  setRuleEnabled,
  updateCustomRule,
} from '@/lib/repo/rules';
import {
  addChapterSchema,
  chapterPatchSchema,
  customRuleSchema,
  interviewInputSchema,
  projectDraftSchema,
  ruleJudgmentSchema,
  ruleMetaSchema,
} from '@/lib/validations/writing';
import { saveRuleMeta } from '@/lib/repo/ablation';
import { auditBook, auditSummary } from '@/lib/standard/audit';
import { checkChapter } from '@/lib/standard/gates';

export type ActionResult = { ok: boolean; message: string };

/**
 * 表单型 Server Action 的统一反馈：成功/失败都回到来源页并显示一条短提示。
 * returnTo 只接受站内绝对路径，避免开放重定向。
 */
function redirectWithNotice(formData: FormData, message: string, kind: 'ok' | 'error' = 'ok'): never {
  const raw = String(formData.get('returnTo') ?? '').trim();
  const path = raw.startsWith('/') && !raw.startsWith('//') ? raw : '/studio';
  const url = new URL(path, 'http://localhost');
  url.searchParams.set(kind === 'error' ? 'error' : 'notice', message);
  redirect(url.pathname + url.search);
}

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
    redirect('/studio/new?error=' + encodeURIComponent('给稿子起个名字再开始'));
  }

  const project = await createProject(ownerId, parsed.data);
  await initializeProjectRules(ownerId, project.id);
  revalidatePath('/studio');
  // 新流程：开题只起工作名，接着进工作台对话；完整立项表单留在 /setup 随时补。
  redirect(`/studio/${project.id}/workbench`);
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
  if (!parsed.success) redirectWithNotice(formData, '立项信息不合法，请检查后重试', 'error');
  await updateProject(ownerId, projectId, parsed.data);
  revalidatePath(`/studio/${projectId}`);
  revalidatePath(`/studio/${projectId}/setup`);
  redirectWithNotice(formData, '地基已保存');
}

/** 章纲页「加一章」：表单提交版本，直接接在 <form action> 上。 */
export async function addChapterFormAction(projectId: string, formData: FormData): Promise<void> {
  const ownerId = await requireOwnerId();
  if (!(await assertOwnsProject(ownerId, projectId))) redirectWithNotice(formData, '找不到这本稿子', 'error');
  const title = String(formData.get('title') ?? '').trim();
  const parsed = addChapterSchema.safeParse({ projectId, title });
  if (!parsed.success) redirectWithNotice(formData, '章节标题不合法', 'error');
  await addChapter(parsed.data.projectId, parsed.data.title);
  revalidatePath(`/studio/${projectId}/outline`);
  revalidatePath(`/studio/${projectId}`);
  redirectWithNotice(formData, '章节已添加');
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
    const found = await getChapter(ownerId, chapterId);
    const rules = found ? await listEnabledRules(ownerId, found.project.id) : [];
    const report = checkChapter(
      {
        claim: parsed.data.claim ?? '',
        body: parsed.data.body ?? '',
      },
      rules,
    );
    return {
      ok: true,
      message: report.failCount === 0 ? '已保存，门禁全过' : `已保存，${report.failCount} 项待修`,
      failCount: report.failCount,
    };
  }
  return { ok: true, message: '已保存' };
}

export async function deleteChapterAction(chapterId: string, projectId: string, formData: FormData): Promise<void> {
  const ownerId = await requireOwnerId();
  await deleteChapter(ownerId, chapterId);
  revalidatePath(`/studio/${projectId}/outline`);
  redirectWithNotice(formData, '章节已删除');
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

  const rules = await listEnabledRules(ownerId, projectId);
  const judgments = await listRuleJudgments(ownerId, projectId);
  const items = auditBook(book.project, book.chapters, rules, judgments);
  const summary = auditSummary(items, rules);
  await addAudit({ projectId, items, summary });
  revalidatePath(`/studio/${projectId}/audit`);
  revalidatePath(`/studio/${projectId}`);
  return { ok: true, message: summary };
}

/** 审校页的表单版本：结果只落库，不弹提示，页面刷新后自己看结论。 */
export async function runAuditFormAction(projectId: string, formData: FormData): Promise<void> {
  const result = await runAuditAction(projectId);
  revalidatePath(`/studio/${projectId}/audit`);
  redirectWithNotice(formData, result.message, result.ok ? 'ok' : 'error');
}

/** 规则页：一次保存这本书的全部开关。未勾选的条目会显式关闭。 */
export async function saveProjectRulesAction(projectId: string, formData: FormData): Promise<void> {
  const ownerId = await requireOwnerId();
  const ids = formData.getAll('ruleIds').map(String);
  const checked = new Set(formData.getAll('enabled').map(String));
  for (const ruleUuid of ids) {
    await setRuleEnabled(ownerId, projectId, ruleUuid, checked.has(ruleUuid));
  }
  revalidatePath(`/studio/${projectId}/rules`);
  revalidatePath(`/studio/${projectId}/audit`);
  revalidatePath(`/studio/${projectId}/export`);
  revalidatePath(`/studio/${projectId}`);
  redirectWithNotice(formData, '规则配置已保存');
}

function parseCustomRule(formData: FormData) {
  return customRuleSchema.safeParse({
    name: String(formData.get('name') ?? ''),
    rule: String(formData.get('rule') ?? ''),
    check: String(formData.get('check') ?? ''),
    plain: String(formData.get('plain') ?? ''),
    // P5：来源四类受控。表单留空时由服务端补 custom: 前缀，不给前端伪装来源的机会。
    origin: (() => {
      const raw = String(formData.get('origin') ?? '').trim();
      return raw.length > 0 ? raw : 'custom:作者自定义';
    })(),
    stage: String(formData.get('stage') ?? 'draft'),
    ask1: String(formData.get('ask1') ?? ''),
    ask2: String(formData.get('ask2') ?? ''),
  });
}

export async function createRuleAction(projectId: string, formData: FormData): Promise<void> {
  const ownerId = await requireOwnerId();
  const parsed = parseCustomRule(formData);
  if (!parsed.success) redirectWithNotice(formData, parsed.error.issues[0]?.message ?? '规则内容不合法', 'error');
  const { ask1, ask2, ...rest } = parsed.data;
  await createCustomRule(ownerId, projectId, {
    ...rest,
    ask: [ask1, ask2].filter((q) => q.length > 0),
  });
  revalidatePath(`/studio/${projectId}/rules`);
  revalidatePath(`/studio/${projectId}/audit`);
  redirectWithNotice(formData, '规则已创建');
}

export async function updateRuleAction(ruleUuid: string, formData: FormData): Promise<void> {
  const ownerId = await requireOwnerId();
  const parsed = parseCustomRule(formData);
  if (!parsed.success) redirectWithNotice(formData, parsed.error.issues[0]?.message ?? '规则内容不合法', 'error');
  const { ask1, ask2, ...rest } = parsed.data;
  await updateCustomRule(ownerId, ruleUuid, {
    ...rest,
    ask: [ask1, ask2].filter((q) => q.length > 0),
  });
  revalidatePath(formData.get('projectId') ? `/studio/${String(formData.get('projectId'))}/rules` : '/studio');
  redirectWithNotice(formData, '规则已更新');
}

export async function deleteRuleAction(ruleUuid: string, projectId: string, formData: FormData): Promise<void> {
  const ownerId = await requireOwnerId();
  await deleteCustomRule(ownerId, ruleUuid);
  revalidatePath(`/studio/${projectId}/rules`);
  revalidatePath(`/studio/${projectId}/audit`);
  redirectWithNotice(formData, '规则已删除');
}

/** 自定义规则的判定由作者写；工具只存档，不代判。 */
export async function saveRuleJudgmentAction(
  projectId: string,
  ruleUuid: string,
  formData: FormData,
): Promise<void> {
  const ownerId = await requireOwnerId();
  const parsed = ruleJudgmentSchema.safeParse({
    evidence: String(formData.get('evidence') ?? ''),
    pass: formData.get('pass') === 'on',
  });
  if (!parsed.success) redirectWithNotice(formData, parsed.error.issues[0]?.message ?? '判定内容不合法', 'error');
  await saveRuleJudgment(ownerId, projectId, ruleUuid, parsed.data.pass, parsed.data.evidence);
  revalidatePath(`/studio/${projectId}/audit`);
  redirectWithNotice(formData, '判定已保存');
}

/** P5 规则补充信息：作者填场景/预期/副作用/优先级，服务端校验规则归属后覆盖写入。 */
export async function saveRuleMetaAction(
  projectId: string,
  ruleUuid: string,
  formData: FormData,
): Promise<void> {
  const ownerId = await requireOwnerId();
  const parsed = ruleMetaSchema.safeParse({
    ruleId: ruleUuid,
    articleType: String(formData.get('articleType') ?? ''),
    scene: String(formData.get('scene') ?? ''),
    expected: String(formData.get('expected') ?? ''),
    sideEffect: String(formData.get('sideEffect') ?? ''),
    priority: String(formData.get('priority') ?? '0'),
  });
  if (!parsed.success) redirectWithNotice(formData, parsed.error.issues[0]?.message ?? '规则补充信息不合法', 'error');
  await saveRuleMeta({ ownerId, ...parsed.data });
  revalidatePath(`/studio/${projectId}/rules`);
  redirectWithNotice(formData, '规则补充信息已保存');
}

export async function deleteProjectAction(projectId: string, formData: FormData): Promise<void> {
  const ownerId = await requireOwnerId();
  await deleteProjectRuleData(ownerId, projectId);
  await deleteProject(ownerId, projectId);
  revalidatePath('/studio');
  redirectWithNotice(formData, '稿子已删除');
}

/** 章纲页的批量保存：每章一行，提交时一次性写回。 */
export async function saveOutlineAction(projectId: string, formData: FormData): Promise<void> {
  const ownerId = await requireOwnerId();
  const book = await getBookForExport(ownerId, projectId);
  if (!book) redirectWithNotice(formData, '找不到这本稿子', 'error');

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
  redirectWithNotice(formData, '章纲已保存');
}
