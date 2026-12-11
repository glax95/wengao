import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { ownsProject } from '@/lib/repo/conversation';
import { getFirstRun } from '@/lib/repo/first-run';
import { runFirstResponse } from '@/lib/agent/first-response';

/**
 * UX-7.1 首轮启动触发与状态查询。
 * /api 不在 middleware 的 /studio 保护前缀内，两个入口都自行 requireOwnerId +
 * 项目归属校验。GET 只读状态；POST 触发一次幂等启动，completed 不重跑，
 * failed 只有显式 { retry: true } 才会 CAS 转回 pending 再抢占。
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const projectSchema = z.object({ projectId: z.string().uuid('projectId 格式不对') });
const bodySchema = z.object({ retry: z.boolean().optional() });

type RouteContext = { params: Promise<{ projectId: string }> };

async function authorize(ownerId: string, context: RouteContext): Promise<string | null> {
  const parsed = projectSchema.safeParse(await context.params);
  if (!parsed.success || !(await ownsProject(ownerId, parsed.data.projectId))) return null;
  return parsed.data.projectId;
}

export async function GET(_request: Request, context: RouteContext) {
  const ownerId = await requireOwnerId();
  const projectId = await authorize(ownerId, context);
  if (!projectId) return NextResponse.json({ error: '找不到这本稿子' }, { status: 404 });
  const run = await getFirstRun(ownerId, projectId);
  return NextResponse.json({
    status: run?.status ?? 'none',
    error: run?.error ?? '',
    attempts: run?.attempts ?? 0,
    idempotencyKey: run?.idempotencyKey ?? null,
  });
}

export async function POST(request: Request, context: RouteContext) {
  const ownerId = await requireOwnerId();
  const projectId = await authorize(ownerId, context);
  if (!projectId) return NextResponse.json({ error: '找不到这本稿子' }, { status: 404 });
  const raw: unknown = await request.json().catch(() => ({}));
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: '请求格式不对' }, { status: 400 });
  }

  const result = await runFirstResponse({ ownerId, projectId, retry: parsed.data.retry === true });
  return NextResponse.json({
    status: result.status,
    executed: result.executed,
    degraded: result.degraded,
    error: result.error,
  });
}
