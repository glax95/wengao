import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerId } from '@/lib/auth/session';
import {
  suggestRelationFromInsight,
  confirmRelationSuggestion,
  rejectRelationSuggestion,
  listRelationViewsForProject,
} from '@/lib/p15/relation-service';
import { isRelationType } from '@/lib/agent/relation-types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const suggestSchema = z.object({
  insightId: z.string().uuid(),
  fromIdeaId: z.string().uuid(),
  toIdeaId: z.string().uuid(),
  projectId: z.string().uuid(),
  relationType: z.string().max(40).optional(),
});
const actSchema = z.object({
  relationId: z.string().uuid(),
  eventId: z.string().uuid().optional(),
  reason: z.string().max(500).optional(),
});

/** 列出项目内关系视图（含 AI 建议与作者确认态）。 */
export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const projectId = new URL(request.url).searchParams.get('projectId') ?? '';
  if (!/^[0-9a-f-]{36}$/i.test(projectId)) return NextResponse.json({ error: '项目编号不合法' }, { status: 400 });
  try {
    return NextResponse.json({ relations: await listRelationViewsForProject(ownerId, projectId) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : '查询关系失败' }, { status: 400 });
  }
}

/** 从洞察派生一条 pending 关系建议；强关系需作者显式指定。 */
export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const parsed = suggestSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: '建议参数不合法' }, { status: 400 });
  const b = parsed.data;
  if (b.relationType && !isRelationType(b.relationType)) {
    return NextResponse.json({ error: '不支持的关系类型' }, { status: 400 });
  }
  const result = await suggestRelationFromInsight({
    ownerId,
    projectId: b.projectId,
    insightId: b.insightId,
    fromIdeaId: b.fromIdeaId,
    toIdeaId: b.toIdeaId,
    ...(b.relationType ? { relationType: b.relationType } : {}),
  });
  if (!result.relation) return NextResponse.json({ error: result.reason }, { status: 400 });
  return NextResponse.json(result, { status: 201 });
}

/** PATCH action=confirm 需要真实事件 id；action=reject 需要原因。 */
export async function PATCH(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const parsed = actSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: '操作参数不合法' }, { status: 400 });
  const b = parsed.data;
  const action = (raw as Record<string, unknown>).action;
  try {
    if (action === 'confirm') {
      if (!b.eventId) return NextResponse.json({ error: '确认必须提供真实事件编号' }, { status: 400 });
      const row = await confirmRelationSuggestion(ownerId, b.relationId, b.eventId);
      if (!row) return NextResponse.json({ error: '关系不存在或已确认' }, { status: 404 });
      return NextResponse.json({ relation: row });
    }
    if (action === 'reject') {
      if (!b.reason?.trim()) return NextResponse.json({ error: '排除关系必须给原因' }, { status: 400 });
      const row = await rejectRelationSuggestion(ownerId, b.relationId, b.reason);
      if (!row) return NextResponse.json({ error: '关系不存在或已处理' }, { status: 404 });
      return NextResponse.json({ relation: row });
    }
    return NextResponse.json({ error: '未知操作' }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : '操作失败' }, { status: 400 });
  }
}
