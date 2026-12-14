import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerId } from '@/lib/auth/session';
import { createJob, listJobs } from '@/lib/p15/jobs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z.object({
  jobType: z.enum(['review', 'growth', 'topic_candidate']),
  idempotencyKey: z.string().trim().min(8).max(200),
  inputJson: z.record(z.unknown()).optional(),
});

/** 列出任务（可 ?jobType=review 过滤）。 */
export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const jobType = new URL(request.url).searchParams.get('jobType') ?? undefined;
  return NextResponse.json({ jobs: await listJobs(ownerId, jobType) });
}

/** 创建任务；同幂等键返回既有任务，不重复执行。 */
export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? '任务参数不合法' }, { status: 400 });
  const b = parsed.data;
  const result = await createJob({
    ownerId,
    jobType: b.jobType,
    idempotencyKey: b.idempotencyKey,
    ...(b.inputJson ? { inputJson: b.inputJson } : {}),
  });
  return NextResponse.json(result, { status: result.created ? 201 : 200 });
}
