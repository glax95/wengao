import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerId } from '@/lib/auth/session';
import { createHash } from 'node:crypto';
import { periodKeyOf } from '@/lib/p15/review-service';
import { createJob, countActiveJobs } from '@/lib/p15/jobs';
import { startP157Worker } from '@/lib/p157/worker';
import { getLatestReview, getReviewVersion, listReviewVersions } from '@/lib/repo/thought-reviews';
import { isValidLocalDate } from '@/lib/p13/shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  from: z.string().refine((v) => isValidLocalDate(v), '开始日期格式应为 YYYY-MM-DD'),
  to: z.string().refine((v) => isValidLocalDate(v), '结束日期格式应为 YYYY-MM-DD'),
  granularity: z.enum(['week', 'month', 'custom']).default('custom'),
  entryTypes: z.array(z.string().max(40)).max(8).optional(),
  maxSources: z.number().int().min(1).max(40).optional(),
  mode: z.enum(['rule', 'ai']).default('rule'),
  force: z.boolean().default(false),
  requestKey: z.string().max(200).optional(),
});

/** 读取指定周期最新回顾；?versions=1 返回该周期全部历史版本。 */
export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const url = new URL(request.url);
  const from = url.searchParams.get('from') ?? '';
  const to = url.searchParams.get('to') ?? '';
  const granularity = (url.searchParams.get('granularity') ?? 'custom') as 'week' | 'month' | 'custom';
  if (!isValidLocalDate(from) || !isValidLocalDate(to) || from > to) {
    return NextResponse.json({ error: '时间范围不合法' }, { status: 400 });
  }
  const periodKey = periodKeyOf(from, to, granularity);
  if (url.searchParams.get('versions') === '1') {
    return NextResponse.json({ periodKey, versions: await listReviewVersions(ownerId, periodKey) });
  }
  const version = Number(url.searchParams.get('version') ?? 0);
  if (Number.isInteger(version) && version > 0) {
    const selected = await getReviewVersion(ownerId, periodKey, version);
    if (!selected) return NextResponse.json({ error: '该版本不存在或无权访问' }, { status: 404 });
    return NextResponse.json({ periodKey, review: selected });
  }
  return NextResponse.json({ periodKey, review: await getLatestReview(ownerId, periodKey) });
}

/**
 * 请求生成回顾：立即返回任务 id 与状态，Worker 后台执行。
 * 同一幂等键不重复建任务；用户可用 /api/p15/jobs/[id] 查看进度与失败原因。
 */
export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? '请求不合法' }, { status: 400 });
  }
  const b = parsed.data;
  if (b.from > b.to) return NextResponse.json({ error: '开始日期不能晚于结束日期' }, { status: 400 });
  const scope = {
    from: b.from,
    to: b.to,
    ...(b.entryTypes ? { entryTypes: b.entryTypes } : {}),
    ...(b.maxSources ? { maxSources: b.maxSources } : {}),
  };
  const periodKey = periodKeyOf(b.from, b.to, b.granularity);
  const requestKey = b.requestKey
    ?? `review:${periodKey}:${b.mode}:${b.force ? 'force' : 'cached'}:${JSON.stringify(scope)}`.slice(0, 200);
  const idempotencyKey = createHash('sha256')
    .update(`${ownerId}\u0000${requestKey}`)
    .digest('hex');
  try {
    if (await countActiveJobs(ownerId, 'review') >= 2) {
      return NextResponse.json({ error: '当前回顾任务较多，请等待现有任务完成' }, { status: 429 });
    }
    const { job, created } = await createJob({
      ownerId,
      jobType: 'review',
      idempotencyKey,
      inputJson: { ...scope, granularity: b.granularity, mode: b.mode, force: b.force, periodKey },
    });
    // 只在 Node 运行时懒启动；幂等，重复调用不会开多个轮询定时器。
    if (process.env.P15_WORKER_ENABLED !== '0') startP157Worker();
    return NextResponse.json({ jobId: job.id, status: job.status, created, requestKey }, { status: created ? 202 : 200 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : '创建回顾任务失败' }, { status: 500 });
  }
}
