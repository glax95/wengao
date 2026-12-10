import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import {
  getWork,
  addWorkMetric,
  listWorkMetrics,
  listGrowthExperiments,
} from '@/lib/repo/growth';

/** 单件作品：GET 汇总（含指标与实验）；POST 补录一条指标。 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ workId: string }> };

const metricSchema = z.object({
  platform: z.string().trim().min(1).max(60),
  metric: z.string().trim().min(1).max(60),
  value: z.string().trim().min(1).max(120),
  source: z.enum(['manual', 'file']),
});

export async function GET(_request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { workId } = await params;
  try {
    const [work, metrics, experiments] = await Promise.all([
      getWork(ownerId, workId),
      listWorkMetrics(ownerId, workId),
      listGrowthExperiments(ownerId, workId),
    ]);
    return NextResponse.json({
      work: {
        id: work.id,
        projectId: work.projectId,
        title: work.title,
        summary: work.summary,
        retrospective: work.retrospective,
        createdAt: work.createdAt.toISOString(),
      },
      metrics: metrics.map((m) => ({
        id: m.id,
        platform: m.platform,
        metric: m.metric,
        value: m.value,
        source: m.source,
        capturedAt: m.capturedAt.toISOString(),
      })),
      experiments: experiments.map((e) => ({
        id: e.id,
        hypothesis: e.hypothesis,
        variable: e.variable,
        result: e.result,
        status: e.status,
        createdAt: e.createdAt.toISOString(),
      })),
    });
  } catch {
    return NextResponse.json({ error: '找不到这件作品' }, { status: 404 });
  }
}

/** 补录指标：source 只认 manual|file，服务端不接收 ai，杜绝编造平台数据。 */
export async function POST(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { workId } = await params;
  const raw: unknown = await request.json().catch(() => null);
  const parsed = metricSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? '数据格式不对' }, { status: 400 });
  }
  try {
    const saved = await addWorkMetric({ ownerId, workId, ...parsed.data });
    return NextResponse.json(
      { metric: { ...saved, capturedAt: saved.capturedAt.toISOString() } },
      { status: 201 },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : '补录失败';
    return NextResponse.json({ error: msg }, { status: 404 });
  }
}
