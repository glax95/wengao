import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerId } from '@/lib/auth/session';
import { confirmMerge } from '@/lib/repo/p157-candidates';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z.object({
  primaryId: z.string().uuid(),
  duplicateIds: z.array(z.string().uuid()).min(1).max(10),
  requestKey: z.string().max(200).optional(),
});

/** 合并必须由作者显式确认；AI 只可建议。被合并候选保留、来源归并、事件留痕。 */
export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? '请求不合法' }, { status: 400 });
  const b = parsed.data;
  const requestKey = b.requestKey ?? createHash('sha256')
    .update([ownerId, b.primaryId, ...b.duplicateIds].join('\u0000'))
    .digest('hex');
  const ok = await confirmMerge({ ownerId, primaryId: b.primaryId, duplicateIds: b.duplicateIds, requestKey });
  if (!ok) return NextResponse.json({ error: '合并参数不合法或候选不存在' }, { status: 400 });
  return NextResponse.json({ merged: true, primaryId: b.primaryId });
}
