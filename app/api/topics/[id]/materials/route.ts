import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerId } from '@/lib/auth/session';
import {
  decideInterviewCandidate, InterviewCandidateError, listInterviewCandidates,
} from '@/lib/repo/interview-candidates';
import { validateInterviewScope, InterviewAccessError } from '@/lib/repo/interview-sessions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };
const UUID = z.string().uuid();

/** 按 Topic 过滤素材候选，避免详情页混入其他主题的回答。 */
export async function GET(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  const url = new URL(request.url);
  const projectId = url.searchParams.get('projectId') ?? '';
  const status = url.searchParams.get('status') ?? 'pending';
  if (!UUID.safeParse(id).success || !UUID.safeParse(projectId).success) {
    return NextResponse.json({ error: 'id 或 projectId 不合法' }, { status: 400 });
  }
  try {
    await validateInterviewScope(ownerId, projectId, { type: 'topic', id });
    const candidates = await listInterviewCandidates(ownerId, projectId, status, id);
    return NextResponse.json({ candidates });
  } catch (error) {
    if (error instanceof InterviewAccessError || error instanceof InterviewCandidateError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    throw error;
  }
}

/** 作者逐条处置候选；只接受属于当前 Topic 的候选，确认才进入正式思想资产。 */
export async function POST(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  const parsed = z.object({
    projectId: UUID,
    candidateId: UUID,
    decision: z.enum(['confirmed', 'rejected']),
    content: z.string().trim().min(1).max(4000).optional(),
  }).safeParse(await request.json().catch(() => null));
  if (!parsed.success || !UUID.safeParse(id).success) {
    return NextResponse.json({ error: parsed.success ? 'id 不合法' : parsed.error.issues[0]?.message ?? '参数不合法' }, { status: 400 });
  }
  const input = parsed.data;
  try {
    await validateInterviewScope(ownerId, input.projectId, { type: 'topic', id });
    const all = await listInterviewCandidates(ownerId, input.projectId, 'all', id);
    const target = all.find((c) => c.id === input.candidateId);
    if (!target) return NextResponse.json({ error: '这条候选不属于当前选题' }, { status: 404 });
    const result = await decideInterviewCandidate({
      ownerId,
      candidateId: input.candidateId,
      decision: input.decision,
      ...(input.content ? { content: input.content } : {}),
    });
    if (!result) return NextResponse.json({ error: '这条候选已处理过' }, { status: 409 });
    return NextResponse.json({
      ok: true,
      status: result.candidate.status,
      cardId: result.cardId,
      message: result.cardId ? '已确认，原始回答与来源链路都保留了' : '已拒绝，原始回答仍保留',
    });
  } catch (error) {
    if (error instanceof InterviewAccessError || error instanceof InterviewCandidateError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    throw error;
  }
}
