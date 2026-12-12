'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import {
  addAudit,
  addChapter,
  addInterview,
  assertOwnsProject,
  confirmOutlineProposal,
  createProject,
  deleteChapter,
  deleteProject,
  getBookForExport,
  getChapter,
  updateChapter,
  updateProject,
  OutlineValidationError,
  type OutlineChapterInput,
} from '@/lib/repo/writing';
import { appendMessage, updateIdeaCard } from '@/lib/repo/conversation';
import { adoptDraftToChapter } from '@/lib/repo/drafts';
import { ensureFirstRun, firstOpeningDedupeKey } from '@/lib/repo/first-run';
import { runFirstResponse } from '@/lib/agent/first-response';
import {
  createCustomRule,
  deleteCustomRule,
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
import { titleFromOpening } from '@/lib/opening';
import { auditBook, auditSummary } from '@/lib/standard/audit';
import { checkChapter } from '@/lib/standard/gates';

export type ActionResult = { ok: boolean; message: string };

/** P7 六类思想对象：服务端白名单，表单传任何别的值都拒绝。 */
const IDEA_OBJECT_TYPES = new Set(['claim', 'experience', 'evidence', 'counter', 'fact', 'preference']);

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

/** 立项：一次提交全部字段，缺的留空，回头再补。UX-2 起 opening 可代替 title 开局。 */
export async function createProjectAction(formData: FormData): Promise<void> {
  const ownerId = await requireOwnerId();
  const parts = [1, 2, 3, 4, 5].map((i) => String(formData.get(`part${i}`) ?? '').trim());
  const opening = String(formData.get('opening') ?? '').trim();
  const rawTitle = String(formData.get('title') ?? '').trim();
  // 新建页只填 opening；旧立项表单仍传 title。两者都没有时用默认名。
  const title = rawTitle || (opening ? titleFromOpening(opening) : '未命名稿子');

  const parsed = projectDraftSchema.safeParse({
    title,
    opening,
    premise: String(formData.get('premise') ?? ''),
    reader: String(formData.get('reader') ?? ''),
    promise: String(formData.get('promise') ?? ''),
    modelType: String(formData.get('modelType') ?? ''),
    frameworkName: String(formData.get('frameworkName') ?? ''),
    frameworkParts: parts,
    boundary: String(formData.get('boundary') ?? ''),
  });

  if (!parsed.success) {
    redirect('/studio/new?error=' + encodeURIComponent(opening ? '开头说的太多了，先说一句就好' : '先说说你想写什么'));
  }

  const project = await createProject(ownerId, parsed.data);
  await initializeProjectRules(ownerId, project.id);

  // UX-2 + UX-7.1：作者第一句话原样落成工作台第一条 user 消息，并先把原句存进
  // project_first_runs.opening_text——即使 messages 落库失败，首句也不会丢，首轮可重试补写。
  if (opening) {
    try {
      await appendMessage({
        ownerId,
        projectId: project.id,
        role: 'user',
        source: 'user',
        content: opening,
        trace: [],
        dedupeKey: firstOpeningDedupeKey(project.id),
      });
    } catch (err) {
      console.error('[createProject] 首句落库失败（已留存在首轮状态行）', err);
    }
    try {
      await ensureFirstRun({ ownerId, projectId: project.id, openingText: opening });
    } catch (err) {
      console.error('[createProject] 首轮状态初始化失败', err);
    }
  }

  revalidatePath('/studio');
  // Q16：新建与从列表重进统一落工作台；完整立项表单留在 /setup 随时补。
  redirect(`/studio/${project.id}/workbench`);
}

/** UX-7.1：失败后的显式重试入口；completed/pending 不重跑，重复点也受 CAS 约束。 */
export async function retryFirstResponseAction(
  projectId: string,
  _formData?: FormData,
): Promise<void> {
  const ownerId = await requireOwnerId();
  if (!(await assertOwnsProject(ownerId, projectId))) return;
  await runFirstResponse({ ownerId, projectId, retry: true });
  revalidatePath(`/studio/${projectId}/workbench`);
}

/**
 * UX-7.3：服务端幂等采纳草稿到章节正文。正文更新与采纳记录同事务，
 * 刷新/重复点击/网络重试都由唯一键兜底，不重复追加。返回最新正文供客户端同步。
 */
export async function adoptDraftAction(
  projectId: string,
  chapterId: string,
  messageId: string,
  dedupeKey?: string,
): Promise<ActionResult & { body?: string; already?: boolean }> {
  const ownerId = await requireOwnerId();
  if (!(await assertOwnsProject(ownerId, projectId))) return { ok: false, message: '找不到这本稿子' };
  const result = await adoptDraftToChapter({
    ownerId, projectId, chapterId, messageId,
    ...(dedupeKey !== undefined ? { dedupeKey } : {}),
  });
  if (!result.ok) return { ok: false, message: result.reason };
  revalidatePath(`/studio/${projectId}/chapter/${chapterId}`);
  return {
    ok: true,
    message: result.already ? '这条草稿已追加，未重复插入' : '草稿已追加到正文末尾',
    body: result.body,
    already: result.already,
  };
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
  await addChapter(ownerId, parsed.data.projectId, parsed.data.title);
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
  const chapter = await addChapter(ownerId, parsed.data.projectId, parsed.data.title);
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
  await addInterview({ ...parsed.data, ownerId });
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
  await addAudit({ ownerId, projectId, items, summary });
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
  // P8.4：级联删除在单事务内覆盖全部项目作用域表（含规则关联），运行中任务会被拒绝，无部分副作用。
  const result = await deleteProject(ownerId, projectId);
  if (!result.ok) {
    const msg = result.reason === 'running-tasks'
      ? '这本稿子还有任务在跑，请等它结束或稍后重试'
      : '找不到这本稿子';
    redirectWithNotice(formData, msg, 'error');
  }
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

/* --------------------------- P7 思想资产确认 --------------------------- */

/**
 * 工作台右栏观点卡就地操作：确认 / 排除 / 标类别。
 * 服务端校验项目归属；确认把 source 与 status 同时写成 confirmed，
 * 排除只改 status（原话与来源身份保持可查），标类别只改 objectType。
 */
export async function confirmIdeaAction(
  projectId: string,
  cardId: string,
  mode: string,
  formData: FormData,
): Promise<void> {
  const ownerId = await requireOwnerId();
  if (!(await assertOwnsProject(ownerId, projectId))) redirectWithNotice(formData, '找不到这本稿子', 'error');
  if (mode !== 'confirm' && mode !== 'exclude' && mode !== 'setType') {
    redirectWithNotice(formData, '不支持的操作', 'error');
  }

  let patch: Parameters<typeof updateIdeaCard>[2];
  if (mode === 'confirm') {
    // 就地确认：作者点「确认」即认领这条卡本身。confirmedRef 指回卡自身，
    // 展示层据此显示「作者已确认这条观点」，不显示裸 UUID。
    patch = { status: 'confirmed', source: 'confirmed', confirmedRef: cardId };
  } else if (mode === 'exclude') {
    // 排除只改状态，原话与来源身份保持可查，不伪造出处。
    patch = { status: 'excluded' };
  } else {
    const objectType = String(formData.get('objectType') ?? '').trim();
    if (!IDEA_OBJECT_TYPES.has(objectType)) redirectWithNotice(formData, '类别不在可选范围，请重新选一个', 'error');
    patch = { objectType };
  }

  try {
    await updateIdeaCard(ownerId, cardId, patch);
  } catch (e) {
    console.error('[confirmIdea] 更新思想对象失败', e);
    redirectWithNotice(formData, '这条观点不存在或已失效', 'error');
  }
  revalidatePath(`/studio/${projectId}/workbench`);
  redirectWithNotice(
    formData,
    mode === 'confirm' ? '已确认这条观点' : mode === 'exclude' ? '已排除这条观点' : '类别已标注',
  );
}

/* --------------------------- P7 大纲确认生成章节 --------------------------- */

/**
 * 大纲页「确认大纲并生成章节」。提议章节由页面绑定传入，
 * 用户在表单里改过的标题/论点/缺口/顺序以回传值为准，再走同一条校验+落库路径。
 */
export async function confirmOutlineAction(
  projectId: string,
  chapters: OutlineChapterInput[],
  framework: { name: string; parts: string[] },
  formData: FormData,
): Promise<void> {
  const ownerId = await requireOwnerId();
  if (!(await assertOwnsProject(ownerId, projectId))) redirectWithNotice(formData, '找不到这本稿子', 'error');

  const merged: OutlineChapterInput[] = chapters.map((chapter, i) => {
    const title = formData.get(`title-${i}`);
    const claim = formData.get(`claim-${i}`);
    const gap = formData.get(`gap-${i}`);
    const rawIdx = formData.get(`idx-${i}`);
    const idx = rawIdx === null ? chapter.idx : Number(rawIdx);
    return {
      sourceRef: chapter.sourceRef,
      title: title === null ? chapter.title : String(title).trim().slice(0, 60),
      claim: claim === null ? chapter.claim : String(claim).trim().slice(0, 300),
      gap: gap === null ? chapter.gap : String(gap).trim().slice(0, 400),
      idx: Number.isInteger(idx) && idx > 0 ? idx : chapter.idx,
    };
  });
  const frameworkName = formData.get('frameworkName');
  const frameworkParts = formData.get('frameworkParts');
  const resolvedFramework = {
    name: frameworkName === null ? framework.name : String(frameworkName).trim().slice(0, 60),
    parts:
      frameworkParts === null
        ? framework.parts
        : String(frameworkParts).split(/[、,，]/).map((s) => s.trim()).filter(Boolean).slice(0, 12),
  };

  try {
    await confirmOutlineProposal(ownerId, projectId, merged, resolvedFramework);
  } catch (e) {
    // 只把面向作者的校验错误回显；数据库/事务异常记日志，不外泄 SQL 或连接信息。
    if (e instanceof OutlineValidationError) {
      redirectWithNotice(formData, e.message, 'error');
    }
    console.error('[confirmOutline] 生成章节失败', e);
    redirectWithNotice(formData, '大纲未生成，请稍后重试', 'error');
  }
  revalidatePath(`/studio/${projectId}/outline`);
  revalidatePath(`/studio/${projectId}`);
  revalidatePath(`/studio/${projectId}/workbench`);
  redirectWithNotice(formData, '大纲已确认，章节已生成');
}
