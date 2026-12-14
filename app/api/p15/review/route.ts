import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerId } from '@/lib/auth/session';
import { generateReview, periodKeyOf } from '@/lib/p15/review-service';
import { getLatestReview, listReviewVersions } from '@/lib/repo/thought-reviews';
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
  return NextResponse.json({ periodKey, review: await getLatestReview(ownerId, periodKey) });
}

/** 生成回顾：默认规则型零模型调用；mode=ai 需作者明确选择。 */
export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? '请求不合法' }, { status: 400 });
  }
  const b = parsed.data;
  if (b.from > b.to) return NextResponse.json({ error: '开始日期不能晚于结束日期' }, { status: 400 });
  try {
    const result = await generateReview(
      ownerId,
      { from: b.from, to: b.to, ...(b.entryTypes ? { entryTypes: b.entryTypes } : {}), ...(b.maxSources ? { maxSources: b.maxSources } : {}) },
      periodKeyOf(b.from, b.to, b.granularity),
      { mode: b.mode, force: b.force },
    );
    return NextResponse.json(result, { status: result.created ? 201 : 200 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : '生成回顾失败' }, { status: 500 });
  }
}
