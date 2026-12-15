import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerId } from '@/lib/auth/session';
import { buildWritingContext } from '@/lib/agent/writing-context';
import { applyInterviewControl } from '@/lib/agent/interview-control';
import {
  getActiveInterview, InterviewAccessError, latestInterview, validateInterviewScope,
} from '@/lib/repo/interview-sessions';
import { listInterviewCandidates } from '@/lib/repo/interview-candidates';
import { getTopic } from '@/lib/repo/topics';
import { getLatestTopicInterviewSummary } from '@/lib/repo/topic-interview-summaries';
import { generateTopicInterviewSummary } from '@/lib/p16/topic-interview-summary';
import { resolveOwnerConfig } from '@/lib/repo/llm-settings';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

const UUID = z.string().uuid();
const ACTIONS = z.enum([
  'start', 'continue', 'next_question', 'skip_question', 'pause', 'resume',
  'summarize', 'end',
]);
const CONTROL_ACTION: Record<z.infer<typeof ACTIONS>, string> = {
  start: 'start_interview',
  continue: 'continue_interview',
  next_question: 'next_question',
  skip_question: 'skip_question',
  pause: 'pause_interview',
  resume: 'resume_interview',
  summarize: 'summarize_interview',
  end: 'end_interview',
};

/** 读取某 Topic 的真实采访状态、素材计数与最近小结，供详情页如实展示。 */
export async function GET(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  const projectId = new URL(request.url).searchParams.get('projectId') ?? '';
  if (!UUID.safeParse(id).success || !UUID.safeParse(projectId).success) {
    return NextResponse.json({ error: 'id 或 projectId 不合法' }, { status: 400 });
  }
  const scope = { type: 'topic' as const, id };
  try {
    await validateInterviewScope(ownerId, projectId, scope);
    const [topic, active, candidates, summary] = await Promise.all([
      getTopic(ownerId, id),
      getActiveInterview(ownerId, projectId, scope),
      listInterviewCandidates(ownerId, projectId, 'all', id),
      getLatestTopicInterviewSummary(ownerId, id),
    ]);
    const latest = active ? null : await latestInterview(ownerId, projectId, scope);
    return NextResponse.json({
      topicId: id,
      projectId,
      scope,
      active: active?.session ?? null,
      questions: active?.questions ?? [],
      latest: latest?.session ?? null,
      counts: {
        asked: active?.questions.length ?? 0,
        answered: active?.questions.filter((q) => q.status === 'answered').length ?? 0,
        skipped: active?.questions.filter((q) => q.status === 'skipped').length ?? 0,
        confirmed: candidates.filter((c) => c.status === 'confirmed').length,
        pending: candidates.filter((c) => c.status === 'pending').length,
        rejected: candidates.filter((c) => c.status === 'rejected').length,
      },
      gaps: topic?.evidenceGaps ?? [],
      summary,
    });
  } catch (error) {
    if (error instanceof InterviewAccessError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    return NextResponse.json({ error: '采访状态读取失败' }, { status: 400 });
  }
}

/** 从 Topic 发起/控制采访；上下文装配失败必须显式返回，不降级为普通项目采访。 */
export async function POST(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  const raw = await request.json().catch(() => null);
  const parsed = z.object({
    projectId: UUID,
    action: ACTIONS,
    focusDirection: z.string().max(80).optional(),
    requestKey: z.string().max(200).optional(),
  }).safeParse(raw);
  if (!parsed.success || !UUID.safeParse(id).success) {
    return NextResponse.json({ error: parsed.success ? 'id 不合法' : parsed.error.issues[0]?.message ?? '参数不合法' }, { status: 400 });
  }
  const input = parsed.data;
  const scope = { type: 'topic' as const, id };
  try {
    await validateInterviewScope(ownerId, input.projectId, scope);
    const context = await buildWritingContext({
      ownerId,
      projectId: input.projectId,
      stage: 'capture',
      interview: { scope },
    });
    const control = await applyInterviewControl({
      ownerId,
      projectId: input.projectId,
      action: CONTROL_ACTION[input.action] as Parameters<typeof applyInterviewControl>[0]['action'],
      context,
      scope,
      config: await resolveOwnerConfig(ownerId).catch(() => null),
      ...(input.focusDirection ? { focusDirection: input.focusDirection } : {}),
    });
    let summary = await getLatestTopicInterviewSummary(ownerId, id);
    if (input.action === 'summarize' || input.action === 'end') {
      const active = await getActiveInterview(ownerId, input.projectId, scope);
      if (active || input.action === 'end') {
        summary = await generateTopicInterviewSummary({
          ownerId,
          projectId: input.projectId,
          topicId: id,
          ...(active ? { sessionId: active.session.id } : {}),
          requestKey: input.requestKey ?? `${id}:${input.action}:${randomUUID()}`,
        });
      }
    }
    return NextResponse.json({ ...control, summary });
  } catch (error) {
    if (error instanceof InterviewAccessError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    return NextResponse.json({
      error: error instanceof Error ? error.message : '主题采访操作失败，请重试或改选项目级采访',
    }, { status: 409 });
  }
}
