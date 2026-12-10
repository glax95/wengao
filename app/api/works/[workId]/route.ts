import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import {
  getWork,
  addWorkMetric,
  listWorkMetrics,
  listGrowthExperiments,
  requireWork,
} from '@/lib/repo/growth';
import { parseMetricsFile } from '@/lib/agent/metrics-import';

/** 单件作品：GET 汇总（含指标与实验）；POST 补录一条指标或批量导入文件指标。 */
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

const importSchema = z.object({
  action: z.literal('import'),
  format: z.enum(['csv', 'json']),
  text: z.string().max(200_000, '文件超过 20 万字'),
});

/** 补录指标：source 只认 manual|file，服务端不接收 ai，杜绝编造平台数据。 */
export async function POST(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { workId } = await params;
  try {
    await requireWork(ownerId, workId);
  } catch {
    return NextResponse.json({ error: '找不到这件作品' }, { status: 404 });
  }
  const raw: unknown = await request.json().catch(() => null);
  // DEBT-010：批量文件导入，全部标 source=file；逐条走同一 addWorkMetric 归属校验。
  const importParsed = importSchema.safeParse(raw);
  if (importParsed.success) {
    const result = parseMetricsFile(importParsed.data.format, importParsed.data.text);
    if (result.error) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    // 一次最多 500 条，防超长循环写入留下半成品（深审 Should Fix）。
    if (result.metrics.length > 500) {
      return NextResponse.json({ error: '单次最多导入 500 条，请拆分文件' }, { status: 400 });
    }
    let imported = 0;
    for (const metric of result.metrics) {
      await addWorkMetric({ ownerId, workId, ...metric });
      imported += 1;
    }
    return NextResponse.json({ imported }, { status: 201 });
  }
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
