import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { buildWritingContext } from '@/lib/agent/writing-context';
import { validateInterviewScope, InterviewAccessError } from '@/lib/repo/interview-sessions';
import { listTopicTasks } from '@/lib/repo/topic-tasks';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** P16 §9/§12.4：写作准备页读取分层上下文；只展示，不自动创建写作任务。 */
export async function GET(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  const projectId = new URL(request.url).searchParams.get('projectId') ?? '';
  if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9a-f-]{36}$/i.test(projectId)) {
    return NextResponse.json({ error: 'id 或 projectId 不合法' }, { status: 400 });
  }
  try {
    await validateInterviewScope(ownerId, projectId, { type: 'topic', id });
    const [context, tasks] = await Promise.all([
      buildWritingContext({
        ownerId,
        projectId,
        stage: 'capture',
        interview: { scope: { type: 'topic', id } },
      }),
      listTopicTasks(ownerId, id),
    ]);
    return NextResponse.json({
      topicId: id,
      projectId,
      topic: context.topic,
      writingTask: context.writingTask,
      confirmedMaterials: context.interviewConfirmedMaterials,
      rawAnswers: context.interviewRawAnswers,
      pendingMaterials: context.interviewPendingMaterials,
      summary: context.interviewSummary,
      gaps: context.materialGaps,
      structure: context.structure,
      tasks: tasks.map((t) => ({
        id: t.output.id, title: t.output.title, workflowStatus: t.output.workflowStatus,
        projectId: t.output.projectId,
      })),
    });
  } catch (error) {
    if (error instanceof InterviewAccessError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    return NextResponse.json({ error: '写作准备上下文装配失败' }, { status: 409 });
  }
}
