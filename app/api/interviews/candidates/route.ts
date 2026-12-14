import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import {
  decideInterviewCandidate,
  InterviewCandidateError,
  listInterviewCandidates,
} from '@/lib/repo/interview-candidates';

/**
 * P14.5 采访素材候选：作者逐条确认/拒绝。
 * 候选默认 pending，确认才落成 idea_cards；列表按 owner/project 隔离。
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = z.string().uuid();

export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const params = new URL(request.url).searchParams;
  const projectId = params.get('projectId') ?? '';
  const status = params.get('status') ?? 'pending';
  if (!UUID.safeParse(projectId).success) return NextResponse.json({ error: 'projectId 不合法' }, { status: 400 });
  try {
    const candidates = await listInterviewCandidates(ownerId, projectId, status);
    return NextResponse.json({ candidates });
  } catch {
    return NextResponse.json({ error: '找不到这本稿子' }, { status: 404 });
  }
}

export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw = await request.json().catch(() => null);
  const parsed = z.object({
    candidateId: UUID,
    decision: z.enum(['confirmed', 'rejected']),
    content: z.string().trim().min(1).max(4000).optional(),
  }).safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? '参数不合法' }, { status: 400 });
  }
  try {
    const result = await decideInterviewCandidate({
      ownerId,
      candidateId: parsed.data.candidateId,
      decision: parsed.data.decision,
      ...(parsed.data.content ? { content: parsed.data.content } : {}),
    });
    if (!result) return NextResponse.json({ error: '这条候选已处理过' }, { status: 409 });
    return NextResponse.json({
      ok: true,
      status: result.candidate.status,
      cardId: result.cardId,
      message: result.cardId ? '已确认并沉淀为思想资产' : '已拒绝，原始回答仍保留',
    });
  } catch (error) {
    if (error instanceof InterviewCandidateError) {
      return NextResponse.json({ error: error.message }, { status: error.message.includes('稿子') ? 404 : 400 });
    }
    throw error;
  }
}
