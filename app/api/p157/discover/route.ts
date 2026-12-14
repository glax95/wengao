import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerId } from '@/lib/auth/session';
import { createJob, countActiveJobs } from '@/lib/p15/jobs';
import { DISCOVERY_SOURCE_TYPES } from '@/lib/p157/sources';
import { startP157Worker } from '@/lib/p157/worker';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  keyword: z.string().trim().max(120).optional(),
  sourceTypes: z.array(z.enum([...DISCOVERY_SOURCE_TYPES])).max(DISCOVERY_SOURCE_TYPES.length).optional(),
  limitPerType: z.number().int().min(3).max(40).optional(),
  includeInsights: z.boolean().optional(),
  mode: z.enum(['rule', 'ai']).default('rule'),
  requestKey: z.string().max(200).optional(),
});

/** 请求 AI 选题发现：只接受范围/意图，不接受用户输入的选题标题；立即返回任务 id。 */
export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? '请求不合法' }, { status: 400 });
  const b = parsed.data;
  if (b.from && b.to && b.from > b.to) return NextResponse.json({ error: '时间范围不合法' }, { status: 400 });
  const scope = {
    ...(b.from ? { from: b.from } : {}),
    ...(b.to ? { to: b.to } : {}),
    ...(b.keyword ? { keyword: b.keyword } : {}),
    ...(b.sourceTypes ? { sourceTypes: b.sourceTypes } : {}),
    ...(b.limitPerType ? { limitPerType: b.limitPerType } : {}),
    ...(b.includeInsights ? { includeInsights: true } : {}),
  };
  const requestKey = b.requestKey ?? `discover:${JSON.stringify(scope)}:${b.mode}`.slice(0, 200);
  const idempotencyKey = createHash('sha256').update(`${ownerId}\u0000${requestKey}`).digest('hex');
  try {
    if (await countActiveJobs(ownerId, 'topic_discovery') >= 2) {
      return NextResponse.json({ error: '当前发现任务较多，请等待现有任务完成' }, { status: 429 });
    }
    const { job, created } = await createJob({
      ownerId,
      jobType: 'topic_discovery',
      idempotencyKey,
      inputJson: { ...scope, mode: b.mode },
    });
    if (process.env.P15_WORKER_ENABLED !== '0') startP157Worker();
    return NextResponse.json({ jobId: job.id, status: job.status, created, requestKey }, { status: created ? 202 : 200 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : '创建发现任务失败' }, { status: 500 });
  }
}
