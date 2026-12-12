import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { assertOwnsProject } from '@/lib/repo/writing';
import {
  addIdeaRelation,
  confirmIdeaRelationWithEvent,
  listRelationViews,
  rejectIdeaRelation,
} from '@/lib/repo/idea-relations';
import {
  createConfirmationEvent,
  listConfirmationCandidates,
  listConfirmationEvents,
  verifyConfirmationEvent,
} from '@/lib/repo/confirmation-events';
import { buildRelationContext } from '@/lib/agent/relation-context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = z.string().uuid();
const endpointSchema = z.object({
  targetKind: z.enum(['idea_card', 'knowledge_source', 'knowledge_chunk', 'message', 'output_block']),
  targetId: UUID,
  sourceRef: z.string().max(1000).optional(),
  versionId: UUID.nullable().optional(),
  contentHash: z.string().max(200).optional(),
  offset: z.number().int().min(0).max(2_000_000).nullable().optional(),
  length: z.number().int().min(0).max(2_000_000).nullable().optional(),
  snapshotText: z.string().max(2000).optional(),
});

const actionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('add'),
    projectId: UUID,
    fromIdeaId: UUID,
    toIdeaId: UUID,
    relationType: z.string().min(1).max(60),
    relationSemantic: z.enum(['argument', 'structure', 'source', 'general']).optional(),
    source: z.enum(['user', 'ai']).default('ai'),
    reason: z.string().max(500).optional(),
    eventId: UUID.optional(),
    fromEndpoint: endpointSchema.optional(),
    toEndpoint: endpointSchema.optional(),
  }),
  z.object({
    action: z.literal('confirm'),
    projectId: UUID,
    relationId: UUID,
    eventId: UUID,
  }),
  z.object({
    action: z.literal('reject'),
    projectId: UUID,
    relationId: UUID,
    reason: z.string().trim().min(1).max(500),
  }),
  z.object({
    action: z.literal('event'),
    projectId: UUID,
    eventType: z.enum(['message', 'action', 'import']),
    sourceRef: z.string().min(1).max(500),
  }),
]);

function bad(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

function fail(error: unknown) {
  return bad(error instanceof Error ? error.message : '操作失败，请重试');
}

async function requireProject(ownerId: string, projectId: string): Promise<boolean> {
  return assertOwnsProject(ownerId, projectId);
}

/** 列出关系、两端端点、确认依据与可选择的真实作者凭据。 */
export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const projectId = new URL(request.url).searchParams.get('projectId') ?? '';
  if (!UUID.safeParse(projectId).success) return bad('projectId 格式不正确');
  if (!(await requireProject(ownerId, projectId))) return bad('找不到这本稿子', 404);
  const [relations, candidates, events] = await Promise.all([
    listRelationViews(ownerId, { projectId }),
    listConfirmationCandidates(ownerId, projectId),
    listConfirmationEvents(ownerId, projectId),
  ]);
  return NextResponse.json({
    relations,
    candidates,
    events,
    context: buildRelationContext(relations),
  });
}

/** add=新增（AI 默认 pending）/ confirm=凭事件确认 / reject=排除 / event=登记确认凭据。 */
export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const parsed = actionSchema.safeParse(raw);
  if (!parsed.success) {
    return bad(parsed.error.issues[0]?.message ?? '请求格式不对');
  }
  const input = parsed.data;
  if (!(await requireProject(ownerId, input.projectId))) return bad('找不到这本稿子', 404);

  try {
    if (input.action === 'event') {
      const event = await createConfirmationEvent({
        ownerId,
        projectId: input.projectId,
        eventType: input.eventType,
        sourceRef: input.sourceRef,
        actor: ownerId,
      });
      return NextResponse.json({ event }, { status: 201 });
    }
    if (input.action === 'confirm') {
      const relation = await confirmIdeaRelationWithEvent(ownerId, input.relationId, input.eventId);
      if (!relation) return bad('关系不存在或已处理，不能重复确认', 409);
      return NextResponse.json({ relation });
    }
    if (input.action === 'reject') {
      const relation = await rejectIdeaRelation(ownerId, input.relationId, input.reason);
      if (!relation) return bad('关系不存在或已处理', 409);
      return NextResponse.json({ relation });
    }
    if (input.source === 'user' && !input.eventId) {
      return bad('作者直接建立的关系也要选择真实消息或操作作为凭据');
    }
    if (input.source === 'ai' && input.eventId) {
      return bad('AI 建议不能直接带确认凭据，请先保存再确认');
    }
    if (input.eventId && !(await verifyConfirmationEvent(ownerId, input.projectId, input.eventId))) {
      return bad('确认凭据不是有效的作者消息或操作事件');
    }
    const relation = await addIdeaRelation({
      ownerId,
      projectId: input.projectId,
      fromIdeaId: input.fromIdeaId,
      toIdeaId: input.toIdeaId,
      relationType: input.relationType,
      relationSemantic: input.relationSemantic,
      source: input.source,
      reason: input.reason,
      confirmedRef: input.eventId,
      fromEndpoint: input.fromEndpoint,
      toEndpoint: input.toEndpoint,
    });
    if (!relation) return bad('相同关系已存在', 409);
    return NextResponse.json({ relation }, { status: 201 });
  } catch (error) {
    return fail(error);
  }
}
