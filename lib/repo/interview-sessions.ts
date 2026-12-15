import 'server-only';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  interviewQuestions,
  interviewSessions,
  topics,
  topicTaskLinks,
  type InterviewQuestionRow,
  type InterviewSessionRow,
} from '@/lib/db/schema';
import { assertOwnsProject } from '@/lib/repo/writing';
import { getTopic } from '@/lib/repo/topics';
import { getWritingOutput } from '@/lib/repo/writing-outputs';

/**
 * P14.2 采访 session 仓储。
 *
 * 纪律：
 * - 所有入口先校验 owner + project 归属；topic/writing_task scope 再校验对象归属。
 * - 状态更新全部带 version 条件，重复暂停/结束不会写重复记录。
 * - 问题与答案只增不改原话；跳过只改状态，保留问题历史与缺口。
 * - 同一 scope 同时最多一个 active session（数据库部分唯一索引兜底）。
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type InterviewScope =
  | { type: 'project' }
  | { type: 'topic'; id: string }
  | { type: 'writing_task'; id: string };

export type InterviewSessionView = {
  session: InterviewSessionRow;
  questions: InterviewQuestionRow[];
};

export class InterviewAccessError extends Error {
  constructor(message = '找不到这场采访') {
    super(message);
    this.name = 'InterviewAccessError';
  }
}

function scopeIdOf(scope: InterviewScope): string | null {
  return scope.type === 'project' ? null : scope.id;
}

async function requireScope(ownerId: string, projectId: string, scope: InterviewScope): Promise<void> {
  if (!(await assertOwnsProject(ownerId, projectId))) throw new InterviewAccessError('找不到这本稿子');
  if (scope.type === 'project') return;
  if (!UUID_RE.test(scope.id)) throw new InterviewAccessError('采访对象 id 不合法');
  if (scope.type === 'topic') {
    const topic = await getTopic(ownerId, scope.id);
    if (!topic) throw new InterviewAccessError('找不到这条选题');
    // P16 §5.2#3：Topic 是 owner 级实体，scope_project_id 为空时再按既有 topicTaskLinks 判断。
    // 一旦绑定到项目，跨项目访问一律拒绝，不静默降级成项目级采访。
    if (topic.scopeProjectId && topic.scopeProjectId !== projectId) {
      throw new InterviewAccessError('这条选题属于另一本稿子');
    }
    if (!topic.scopeProjectId) {
      const [link] = await db.select({ outputId: topicTaskLinks.outputId })
        .from(topicTaskLinks)
        .where(and(eq(topicTaskLinks.ownerId, ownerId), eq(topicTaskLinks.topicId, scope.id)))
        .limit(1);
      if (link) {
        const linkedOutput = await getWritingOutput(ownerId, link.outputId);
        if (!linkedOutput || linkedOutput.projectId !== projectId) {
          throw new InterviewAccessError('这条选题关联的写作任务属于另一本稿子');
        }
      }
    }
    return;
  }
  const output = await getWritingOutput(ownerId, scope.id);
  if (!output || output.projectId !== projectId) {
    throw new InterviewAccessError('找不到这个写作任务');
  }
}

/** API 入口可显式校验 scope；与 GET/POST 读取、控制使用同一套 owner/project 规则。 */
export async function validateInterviewScope(
  ownerId: string,
  projectId: string,
  scope: InterviewScope,
): Promise<void> {
  await requireScope(ownerId, projectId, scope);
}

async function questionsOf(ownerId: string, projectId: string, sessionId: string): Promise<InterviewQuestionRow[]> {
  return db.select().from(interviewQuestions)
    .where(and(
      eq(interviewQuestions.ownerId, ownerId),
      eq(interviewQuestions.projectId, projectId),
      eq(interviewQuestions.sessionId, sessionId),
    ))
    .orderBy(asc(interviewQuestions.createdAt), asc(interviewQuestions.id));
}

async function viewOf(session: InterviewSessionRow): Promise<InterviewSessionView> {
  return { session, questions: await questionsOf(session.ownerId, session.projectId, session.id) };
}

/** 读取当前 scope 的活动采访；没有返回 null，不伪造 session。 */
export async function getActiveInterview(
  ownerId: string,
  projectId: string,
  scope: InterviewScope = { type: 'project' },
): Promise<InterviewSessionView | null> {
  await requireScope(ownerId, projectId, scope);
  const scopeId = scopeIdOf(scope);
  const where = and(
    eq(interviewSessions.ownerId, ownerId),
    eq(interviewSessions.projectId, projectId),
    eq(interviewSessions.scopeType, scope.type),
    scopeId ? eq(interviewSessions.scopeId, scopeId) : isNull(interviewSessions.scopeId),
    eq(interviewSessions.status, 'active'),
  );
  const [session] = await db.select().from(interviewSessions).where(where).limit(1);
  return session ? viewOf(session) : null;
}

/** 按 id 读取；owner/project 不符直接拒绝。 */
export async function getInterviewById(
  ownerId: string,
  projectId: string,
  sessionId: string,
): Promise<InterviewSessionView | null> {
  if (!UUID_RE.test(sessionId)) throw new InterviewAccessError();
  if (!(await assertOwnsProject(ownerId, projectId))) throw new InterviewAccessError('找不到这本稿子');
  const [session] = await db.select().from(interviewSessions).where(and(
    eq(interviewSessions.id, sessionId),
    eq(interviewSessions.ownerId, ownerId),
    eq(interviewSessions.projectId, projectId),
  )).limit(1);
  return session ? viewOf(session) : null;
}

/**
 * 开始/继续采访：已有 active session 直接复用（幂等），不重复建 session。
 * paused session 通过 resumeInterview 显式恢复，不在这里偷偷复活。
 */
export async function startInterview(input: {
  ownerId: string;
  projectId: string;
  scope?: InterviewScope;
  goal?: string;
}): Promise<{ view: InterviewSessionView; created: boolean }> {
  const scope = input.scope ?? { type: 'project' };
  await requireScope(input.ownerId, input.projectId, scope);
  // 首次主题采访把 owner 级 Topic 绑定到当前项目；这是派生归属，不改写作者原始选题内容。
  if (scope.type === 'topic') {
    await db.update(topics)
      .set({ scopeProjectId: input.projectId, updatedAt: new Date() })
      .where(and(
        eq(topics.id, scope.id),
        eq(topics.ownerId, input.ownerId),
        isNull(topics.scopeProjectId),
      ));
    const bound = await getTopic(input.ownerId, scope.id);
    if (bound?.scopeProjectId && bound.scopeProjectId !== input.projectId) {
      throw new InterviewAccessError('这条选题已被另一本稿子用于采访');
    }
  }
  const active = await getActiveInterview(input.ownerId, input.projectId, scope);
  if (active) return { view: active, created: false };

  const [inserted] = await db.insert(interviewSessions).values({
    ownerId: input.ownerId,
    projectId: input.projectId,
    scopeType: scope.type,
    ...(scopeIdOf(scope) ? { scopeId: scopeIdOf(scope) } : {}),
    goal: (input.goal ?? '').slice(0, 2000),
    status: 'active',
    resumedAt: new Date(),
  }).onConflictDoNothing().returning();
  if (!inserted) {
    // 并发下另一个请求先建了 active session：复用它，不重复开场。
    const winner = await getActiveInterview(input.ownerId, input.projectId, scope);
    if (!winner) throw new InterviewAccessError('采访创建失败');
    return { view: winner, created: false };
  }
  return { view: await viewOf(inserted), created: true };
}

/** 带版本条件的状态迁移；重复操作返回当前状态，不产生第二条记录。 */
async function transition(input: {
  ownerId: string;
  projectId: string;
  sessionId: string;
  from: ReadonlyArray<InterviewSessionRow['status']>;
  to: InterviewSessionRow['status'];
  timestampField?: 'pausedAt' | 'endedAt' | 'resumedAt';
}): Promise<InterviewSessionView> {
  if (!UUID_RE.test(input.sessionId)) throw new InterviewAccessError();
  const current = await getInterviewById(input.ownerId, input.projectId, input.sessionId);
  if (!current) throw new InterviewAccessError();
  if (current.session.status === input.to) return current; // 幂等
  if (!input.from.includes(current.session.status)) throw new InterviewAccessError('当前采访状态不允许这个操作');

  const patch: Partial<typeof interviewSessions.$inferInsert> = {
    status: input.to,
    version: current.session.version + 1,
    updatedAt: new Date(),
  };
  if (input.timestampField) {
    if (input.timestampField === 'pausedAt') patch.pausedAt = new Date();
    if (input.timestampField === 'endedAt') patch.endedAt = new Date();
    if (input.timestampField === 'resumedAt') patch.resumedAt = new Date();
  }
  const [updated] = await db.update(interviewSessions).set(patch).where(and(
    eq(interviewSessions.id, current.session.id),
    eq(interviewSessions.ownerId, input.ownerId),
    eq(interviewSessions.projectId, input.projectId),
    eq(interviewSessions.version, current.session.version),
  )).returning();
  if (updated) return viewOf(updated);
  const fresh = await getInterviewById(input.ownerId, input.projectId, input.sessionId);
  if (!fresh) throw new InterviewAccessError();
  return fresh;
}

/** 暂停：仅 active → paused，重复操作幂等，问题与素材保留。 */
export function pauseInterview(ownerId: string, projectId: string, sessionId: string) {
  return transition({ ownerId, projectId, sessionId, from: ['active'], to: 'paused', timestampField: 'pausedAt' });
}

/** 恢复：仅 paused → active，历史问题与当前问题保留。 */
export function resumeInterview(ownerId: string, projectId: string, sessionId: string) {
  return transition({ ownerId, projectId, sessionId, from: ['paused'], to: 'active', timestampField: 'resumedAt' });
}

/** 结束：active/paused → completed，结束操作可重复执行而不新增状态记录。 */
export function endInterview(ownerId: string, projectId: string, sessionId: string) {
  return transition({ ownerId, projectId, sessionId, from: ['active', 'paused'], to: 'completed', timestampField: 'endedAt' });
}

/** 取消：active/paused → cancelled，历史保留，重复取消幂等。 */
export function cancelInterview(ownerId: string, projectId: string, sessionId: string) {
  return transition({ ownerId, projectId, sessionId, from: ['active', 'paused'], to: 'cancelled', timestampField: 'endedAt' });
}

/** 新增一条问题；同 session 内 questionKey 重复时返回既有行（幂等）。 */
export async function addInterviewQuestion(input: {
  ownerId: string;
  projectId: string;
  sessionId: string;
  questionKey: string;
  text: string;
  gapType?: string;
  direction?: string;
  evidenceRefs?: unknown[];
  rationale?: string;
  sourceMessageId?: string;
  sourceKind?: 'rule' | 'ai';
  promptVersion?: string;
  contextHash?: string;
}): Promise<InterviewQuestionRow> {
  const view = await getInterviewById(input.ownerId, input.projectId, input.sessionId);
  if (!view) throw new InterviewAccessError();
  if (!input.questionKey.trim() || !input.text.trim()) throw new InterviewAccessError('问题内容不能为空');

  const existing = await db.select().from(interviewQuestions).where(and(
    eq(interviewQuestions.sessionId, input.sessionId),
    eq(interviewQuestions.questionKey, input.questionKey),
  )).limit(1);
  if (existing[0]) return existing[0];

  const [inserted] = await db.insert(interviewQuestions).values({
    ownerId: input.ownerId,
    projectId: input.projectId,
    sessionId: input.sessionId,
    questionKey: input.questionKey.slice(0, 300),
    text: input.text.slice(0, 2000),
    gapType: (input.gapType ?? '').slice(0, 80),
    direction: (input.direction ?? '').slice(0, 80),
    evidenceRefs: input.evidenceRefs ?? [],
    rationale: (input.rationale ?? '').slice(0, 2000),
    status: 'asked',
    ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
    sourceKind: input.sourceKind ?? 'rule',
    promptVersion: (input.promptVersion ?? '').slice(0, 120),
    contextHash: (input.contextHash ?? '').slice(0, 200),
    askedAt: new Date(),
  }).onConflictDoNothing().returning();
  if (inserted) return inserted;
  const [winner] = await db.select().from(interviewQuestions).where(and(
    eq(interviewQuestions.sessionId, input.sessionId),
    eq(interviewQuestions.questionKey, input.questionKey),
  )).limit(1);
  if (!winner) throw new InterviewAccessError('问题写入失败');
  return winner;
}

/** 用版本 CAS 更新当前问题，避免并发「换个问题」重复跳题。 */
export async function setCurrentQuestion(
  ownerId: string,
  projectId: string,
  sessionId: string,
  questionId: string,
): Promise<boolean> {
  const view = await getInterviewById(ownerId, projectId, sessionId);
  if (!view) throw new InterviewAccessError();
  const [updated] = await db.update(interviewSessions).set({
    currentQuestionId: questionId,
    version: view.session.version + 1,
    updatedAt: new Date(),
  }).where(and(
    eq(interviewSessions.id, sessionId),
    eq(interviewSessions.ownerId, ownerId),
    eq(interviewSessions.projectId, projectId),
    eq(interviewSessions.version, view.session.version),
  )).returning({ id: interviewSessions.id });
  return Boolean(updated);
}

/** 标记问题被跳过/回答；只允许 asked → 目标状态，重复操作幂等。 */
export async function markQuestion(
  ownerId: string,
  projectId: string,
  sessionId: string,
  questionId: string,
  target: 'skipped' | 'answered',
): Promise<InterviewQuestionRow | null> {
  const view = await getInterviewById(ownerId, projectId, sessionId);
  if (!view) throw new InterviewAccessError();
  const question = view.questions.find((q) => q.id === questionId);
  if (!question) return null;
  if (question.status === target) return question;
  if (question.status !== 'asked') return null;

  const [updated] = await db.update(interviewQuestions).set({
    status: target,
    ...(target === 'skipped' ? { skippedAt: new Date() } : { answeredAt: new Date() }),
    updatedAt: new Date(),
  }).where(and(
    eq(interviewQuestions.id, questionId),
    eq(interviewQuestions.ownerId, ownerId),
    eq(interviewQuestions.projectId, projectId),
    eq(interviewQuestions.status, 'asked'),
  )).returning();
  return updated ?? question;
}

/** 结束/取消后查看保留下来的素材与缺口，不删除历史。 */
export async function interviewSummary(ownerId: string, projectId: string, sessionId: string): Promise<{
  session: InterviewSessionRow;
  asked: number;
  answered: number;
  skipped: number;
  answeredTexts: string[];
  openGaps: string[];
}> {
  const view = await getInterviewById(ownerId, projectId, sessionId);
  if (!view) throw new InterviewAccessError();
  const asked = view.questions.length;
  const answered = view.questions.filter((q) => q.status === 'answered');
  const skipped = view.questions.filter((q) => q.status === 'skipped');
  return {
    session: view.session,
    asked,
    answered: answered.length,
    skipped: skipped.length,
    answeredTexts: answered.map((q) => q.text),
    openGaps: [...new Set(skipped.map((q) => q.gapType).filter(Boolean))],
  };
}

/** 最近一次非活动 session（暂停/结束），供「继续刚才的采访」恢复入口。 */
export async function latestInterview(
  ownerId: string,
  projectId: string,
  scope: InterviewScope = { type: 'project' },
): Promise<InterviewSessionView | null> {
  await requireScope(ownerId, projectId, scope);
  const scopeId = scopeIdOf(scope);
  const [session] = await db.select().from(interviewSessions).where(and(
    eq(interviewSessions.ownerId, ownerId),
    eq(interviewSessions.projectId, projectId),
    eq(interviewSessions.scopeType, scope.type),
    scopeId ? eq(interviewSessions.scopeId, scopeId) : isNull(interviewSessions.scopeId),
  )).orderBy(desc(interviewSessions.updatedAt)).limit(1);
  return session ? viewOf(session) : null;
}
