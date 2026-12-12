import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { ownsProject } from '@/lib/repo/conversation';
import { searchPersonalKnowledge } from '@/lib/repo/personal-knowledge';

/** P10.4 长期个人知识上下文：同一作者跨项目只读检索，路由内自行鉴权。 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const querySchema = z.object({
  projectId: z.string().uuid().optional(),
  query: z.string().max(200).optional(),
  topic: z.string().max(200).optional(),
  source: z.string().max(40).optional(),
  objectType: z.string().max(40).optional(),
  status: z.string().max(40).optional(),
  relationType: z.string().max(40).optional(),
  currentOnly: z.enum(['true', 'false']).optional(),
  includeExcluded: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const raw = Object.fromEntries(new URL(request.url).searchParams.entries());
  const parsed = querySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: '查询参数不合法' }, { status: 400 });
  }
  const input = parsed.data;
  if (input.projectId && !(await ownsProject(ownerId, input.projectId))) {
    return NextResponse.json({ error: '找不到这本稿子' }, { status: 404 });
  }
  const hits = await searchPersonalKnowledge(ownerId, {
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(input.query ? { query: input.query } : {}),
    ...(input.topic ? { topic: input.topic } : {}),
    ...(input.source ? { source: input.source } : {}),
    ...(input.objectType ? { objectType: input.objectType } : {}),
    ...(input.status ? { status: input.status } : {}),
    ...(input.relationType ? { relationType: input.relationType } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
    currentOnly: input.currentOnly === 'true',
    includeExcluded: input.includeExcluded === 'true',
  });
  return NextResponse.json({ hits });
}
