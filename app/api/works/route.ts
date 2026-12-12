import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { getProject, bookStats } from '@/lib/repo/writing';
import {
  createWork,
  listWorks,
  listWorkMetrics,
  listGrowthExperiments,
} from '@/lib/repo/growth';

/** 作品档案（P3）：GET 列本人作品；POST 从一本书建档案，摘要只放客观统计。 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const postSchema = z.object({
  projectId: z.string().uuid(),
  title: z.string().trim().min(1).max(120).optional(),
});

function view(work: Awaited<ReturnType<typeof listWorks>>[number]) {
  return {
    id: work.id,
    projectId: work.projectId,
    title: work.title,
    summary: work.summary,
    hasRetrospective: work.retrospective.trim().length > 0,
    createdAt: work.createdAt.toISOString(),
  };
}

export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const projectId = new URL(request.url).searchParams.get('projectId') ?? undefined;
  const works = await listWorks(ownerId, projectId);
  // 列表附带指标/实验计数，前端不必为每件作品再发请求
  const enriched = await Promise.all(
    works.map(async (w) => ({
      ...view(w),
      metricCount: (await listWorkMetrics(ownerId, w.id)).length,
      experimentCount: (await listGrowthExperiments(ownerId, w.id)).length,
    })),
  );
  return NextResponse.json({ works: enriched });
}

export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const parsed = postSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: 'projectId 格式不对' }, { status: 400 });
  }
  const project = await getProject(ownerId, parsed.data.projectId);
  if (!project) return NextResponse.json({ error: '找不到这本稿子' }, { status: 404 });
  const stats = await bookStats(ownerId, parsed.data.projectId);
  const title = parsed.data.title ?? project.title;
  const summary = `归档时：${stats.chapterCount} 章，约 ${stats.hanCount} 字。`;
  try {
    const work = await createWork({ ownerId, projectId: project.id, title, summary });
    return NextResponse.json({ work: view(work) }, { status: 201 });
  } catch {
    return NextResponse.json({ error: '建立作品档案失败' }, { status: 500 });
  }
}
