import 'server-only';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  ideaCards, interviewMaterialCandidates, messages,
  type InterviewMaterialCandidateRow, type MessageRow,
} from '@/lib/db/schema';
import { assertOwnsProject } from '@/lib/repo/writing';

/**
 * P14.5 采访素材候选仓储。
 * 候选不是资产：只有作者显式确认才落 idea_cards（source=confirmed / status=confirmed）。
 * 原始回答、问题、session、offset 与提取版本一路保留，可回溯。
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OBJECT_TYPES = new Set(['claim', 'experience', 'evidence', 'counter', 'fact', 'preference']);
const MATERIAL_KINDS = new Set([
  'experience', 'decision', 'action', 'result', 'claim', 'reasoning', 'example',
  'counterexample', 'evidence', 'limitation', 'open_question', 'quote', 'fact', 'preference',
]);
const MATERIAL_KIND_BY_OBJECT: Record<string, string> = {
  claim: 'claim', experience: 'experience', evidence: 'evidence',
  counter: 'counterexample', fact: 'evidence', preference: 'claim',
};

export class InterviewCandidateError extends Error {
  constructor(message = '找不到这条素材候选') {
    super(message);
    this.name = 'InterviewCandidateError';
  }
}

/** 采访回答先入候选池；原文与来源消息一并保存，不自动成为作者观点。 */
export async function createInterviewCandidate(input: {
  ownerId: string;
  projectId: string;
  sourceMessageId: string;
  quote: string;
  content?: string;
  objectType?: string;
  sessionId?: string;
  questionId?: string;
  /** P16：主题采访回链 Topic，避免素材候选与选题脱节 */
  topicId?: string;
  materialKind?: string;
  evidenceKind?: string;
  sourceOffset?: number;
  extractionVersion?: string;
  modelName?: string;
  promptVersion?: string;
  supersedesCardId?: string;
}): Promise<InterviewMaterialCandidateRow | null> {
  if (!(await assertOwnsProject(input.ownerId, input.projectId))) throw new InterviewCandidateError('找不到这本稿子');
  if (!UUID_RE.test(input.sourceMessageId)) throw new InterviewCandidateError('来源消息 id 不合法');
  const quote = input.quote.trim();
  if (!quote) return null;
  const objectType = input.objectType && OBJECT_TYPES.has(input.objectType) ? input.objectType : 'claim';
  const materialKind = input.materialKind && MATERIAL_KINDS.has(input.materialKind)
    ? input.materialKind
    : (MATERIAL_KIND_BY_OBJECT[objectType] ?? 'claim');
  const [inserted] = await db.insert(interviewMaterialCandidates).values({
    ownerId: input.ownerId,
    projectId: input.projectId,
    sourceMessageId: input.sourceMessageId,
    quote: quote.slice(0, 4000),
    content: (input.content ?? quote).slice(0, 4000),
    objectType,
    materialKind,
    evidenceKind: input.evidenceKind === 'corrected' ? 'corrected' : 'direct',
    ...(input.sessionId && UUID_RE.test(input.sessionId) ? { sessionId: input.sessionId } : {}),
    ...(input.questionId && UUID_RE.test(input.questionId) ? { questionId: input.questionId } : {}),
    ...(input.topicId && UUID_RE.test(input.topicId) ? { topicId: input.topicId } : {}),
    sourceOffset: Math.max(0, Math.trunc(input.sourceOffset ?? 0)),
    extractionVersion: (input.extractionVersion ?? 'p14.5-deterministic-v1').slice(0, 120),
    modelName: (input.modelName ?? '').slice(0, 120),
    promptVersion: (input.promptVersion ?? '').slice(0, 120),
    ...(input.supersedesCardId && UUID_RE.test(input.supersedesCardId) ? { supersedesCardId: input.supersedesCardId } : {}),
  }).onConflictDoNothing().returning();
  return inserted ?? null;
}

/** 按状态列出当前 owner/project 的素材候选，默认只看待处置项。 */
export async function listInterviewCandidates(
  ownerId: string,
  projectId: string,
  status = 'pending',
  topicId?: string | undefined,
): Promise<InterviewMaterialCandidateRow[]> {
  if (!(await assertOwnsProject(ownerId, projectId))) throw new InterviewCandidateError('找不到这本稿子');
  if (!['pending', 'confirmed', 'rejected', 'all'].includes(status)) throw new InterviewCandidateError('状态不合法');
  return db.select().from(interviewMaterialCandidates).where(and(
    eq(interviewMaterialCandidates.ownerId, ownerId),
    eq(interviewMaterialCandidates.projectId, projectId),
    status === 'all' ? undefined : eq(interviewMaterialCandidates.status, status),
    ...(topicId && UUID_RE.test(topicId) ? [eq(interviewMaterialCandidates.topicId, topicId)] : []),
  )).orderBy(desc(interviewMaterialCandidates.createdAt)).limit(200);
}

/** P16 §9.2#4：把候选引用的作者原话单独取出，进入写作上下文时不与 AI 提炼混层。 */
export async function listInterviewRawAnswers(
  ownerId: string,
  projectId: string,
  messageIds: string[],
): Promise<MessageRow[]> {
  const ids = [...new Set(messageIds)].filter((id) => UUID_RE.test(id));
  if (ids.length === 0) return [];
  return db.select().from(messages).where(and(
    eq(messages.ownerId, ownerId),
    eq(messages.projectId, projectId),
    eq(messages.role, 'user'),
    eq(messages.source, 'user'),
    inArray(messages.id, ids),
  )).orderBy(desc(messages.createdAt)).limit(50);
}

/** 作者逐条处置：确认才落思想资产；拒绝只改状态，保留候选与来源。重复处置幂等。 */
export async function decideInterviewCandidate(input: {
  ownerId: string;
  candidateId: string;
  decision: 'confirmed' | 'rejected';
  content?: string;
}): Promise<{ candidate: InterviewMaterialCandidateRow; cardId: string | null } | null> {
  if (!UUID_RE.test(input.candidateId)) throw new InterviewCandidateError();

  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(interviewMaterialCandidates).where(and(
      eq(interviewMaterialCandidates.id, input.candidateId),
      eq(interviewMaterialCandidates.ownerId, input.ownerId),
    )).limit(1);
    if (!row) throw new InterviewCandidateError();
    if (!(await assertOwnsProject(input.ownerId, row.projectId))) throw new InterviewCandidateError();
    if (row.status !== 'pending') return null;

    let cardId: string | null = null;
    if (input.decision === 'confirmed') {
      const content = (input.content ?? row.content).trim();
      if (!content) throw new InterviewCandidateError('素材内容不能为空');
      const [card] = await tx.insert(ideaCards).values({
        ownerId: row.ownerId,
        projectId: row.projectId,
        tag: row.materialKind || row.objectType || 'claim',
        content: content.slice(0, 4000),
        source: 'confirmed',
        // P16：确认卡保留从 IdeaCard 回到候选/消息/问题/Session/Topic 的完整链路。
        sourceRef: [
          `interview:${row.id}`,
          `message:${row.sourceMessageId}`,
          `question:${row.questionId ?? ''}`,
          `session:${row.sessionId ?? ''}`,
          `topic:${row.topicId ?? ''}`,
        ].join('|'),
        objectType: row.objectType,
        status: 'confirmed',
        confirmedRef: row.sourceMessageId,
        ...(row.topicId ? { supports: row.topicId } : {}),
      }).returning({ id: ideaCards.id });
      cardId = card?.id ?? null;
    }
    const [updated] = await tx.update(interviewMaterialCandidates).set({
      status: input.decision,
      ideaCardId: cardId,
      updatedAt: new Date(),
    }).where(and(
      eq(interviewMaterialCandidates.id, row.id),
      eq(interviewMaterialCandidates.ownerId, input.ownerId),
      eq(interviewMaterialCandidates.status, 'pending'),
    )).returning();
    return { candidate: updated ?? row, cardId };
  });
}
