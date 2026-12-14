import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { buildWritingContext, type ContextStage } from '@/lib/agent/writing-context';
import { applyInterviewControl } from '@/lib/agent/interview-control';
import { resolveOwnerConfig } from '@/lib/repo/llm-settings';
import {
  getActiveInterview,
  latestInterview,
  type InterviewScope,
} from '@/lib/repo/interview-sessions';

/**
 * P14.2 采访 session 查询与控制（不新增独立采访应用）。
 * 聊天框是主入口；本路由供工作台现有入口与回归脚本读取真实状态。
 * 所有 scope 归属在仓储层校验，跨 owner / 跨项目一律拒绝。
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = z.string().uuid();
const SCOPE = z.discriminatedUnion('type', [
  z.object({ type: z.literal('project') }),
  z.object({ type: z.literal('topic'), id: UUID }),
  z.object({ type: z.literal('writing_task'), id: UUID }),
]);
const ACTIONS = z.enum([
  'start_interview', 'continue_interview', 'next_question', 'skip_question',
  'pause_interview', 'resume_interview', 'end_interview', 'summarize_interview',
]);

function scopeOf(input: z.infer<typeof SCOPE>): InterviewScope {
  return input.type === 'project' ? { type: 'project' } : { type: input.type, id: input.id };
}

export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const params = new URL(request.url).searchParams;
  const projectId = params.get('projectId') ?? '';
  if (!UUID.safeParse(projectId).success) return NextResponse.json({ error: 'projectId 不合法' }, { status: 400 });

  try {
    const parsedScope = SCOPE.safeParse({
      type: params.get('scopeType') ?? 'project',
      ...(params.get('scopeId') ? { id: params.get('scopeId') } : {}),
    });
    if (!parsedScope.success) return NextResponse.json({ error: '采访范围不合法' }, { status: 400 });
    const scope = scopeOf(parsedScope.data);
    const active = await getActiveInterview(ownerId, projectId, scope);
    const latest = active ? null : await latestInterview(ownerId, projectId, scope);
    return NextResponse.json({
      active: active?.session ?? null,
      questions: active?.questions ?? [],
      latest: latest?.session ?? null,
    });
  } catch {
    return NextResponse.json({ error: '找不到这本稿子或采访对象' }, { status: 404 });
  }
}

export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw = await request.json().catch(() => null);
  const parsed = z.object({
    projectId: UUID,
    scope: SCOPE.default({ type: 'project' }),
    action: ACTIONS,
    focusDirection: z.string().max(80).optional(),
  }).safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? '参数不合法' }, { status: 400 });
  }
  const input = parsed.data;
  const scope = scopeOf(input.scope);

  // 上下文装配失败不阻断控制动作：宁可承认素材不足，也不伪造问题。
  const context = await buildWritingContext({
    ownerId,
    projectId: input.projectId,
    stage: 'capture' as ContextStage,
  }).catch(() => null);

  try {
    const result = await applyInterviewControl({
      ownerId,
      projectId: input.projectId,
      action: input.action,
      context,
      scope,
      config: await resolveOwnerConfig(ownerId).catch(() => null),
      ...(input.focusDirection ? { focusDirection: input.focusDirection } : {}),
    });
    return NextResponse.json(result);
  } catch {
    return NextResponse.json({ error: '采访状态更新失败' }, { status: 400 });
  }
}
