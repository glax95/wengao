import { createHash, randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerId } from '@/lib/auth/session';
import { createJob, JobError } from '@/lib/p15/jobs';
import { DISCOVERY_SOURCE_TYPES } from '@/lib/p157/sources';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  keyword: z.string().trim().max(120).optional(),
  sourceTypes: z.array(z.enum([...DISCOVERY_SOURCE_TYPES])).max(DISCOVERY_SOURCE_TYPES.length).optional(),
  limitPerType: z.number().int().min(3).max(40).optional(),
  page: z.number().int().min(0).max(1000).optional(),
  includeInsights: z.boolean().optional(),
  /** P16 §2.1#4：默认 AI 主动发现；无 Key 时返回明确降级，不冒充规则为 AI */
  mode: z.enum(['rule', 'ai']).default('ai'),
  /** P16 §2.3：客户端显式带 requestKey = 同一次网络请求重试；不带则每轮新扫描都新建任务 */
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
    ...(b.page !== undefined ? { page: b.page } : {}),
    ...(b.includeInsights !== undefined ? { includeInsights: b.includeInsights } : {}),
  };
  // 用户新点击扫描 = 新的 requestKey（新任务）；只有网络重试重放同一 requestKey 才复用旧任务。
  const requestKey = b.requestKey ?? `discover:${randomUUID()}`;
  const idempotencyKey = createHash('sha256').update(`${ownerId}\u0000${requestKey}`).digest('hex');
  try {
    const { job, created } = await createJob({
      ownerId,
      jobType: 'topic_discovery',
      idempotencyKey,
      inputJson: { ...scope, mode: b.mode },
      maxActiveJobs: 2,
    });
    return NextResponse.json({ jobId: job.id, status: job.status, created, requestKey }, { status: created ? 202 : 200 });
  } catch (error) {
    if (error instanceof JobError) {
      return NextResponse.json({ error: error.message }, { status: 429 });
    }
    return NextResponse.json({ error: error instanceof Error ? error.message : '创建发现任务失败' }, { status: 500 });
  }
}
