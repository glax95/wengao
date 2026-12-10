import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import {
  addGrowthExperiment,
  updateGrowthExperiment,
  requireWork,
} from '@/lib/repo/growth';

/** 增长实验（P3）：POST 建单变量实验；PATCH 更新状态与结果。 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ workId: string }> };

const createSchema = z.object({
  hypothesis: z.string().trim().min(1, '写下实验假设').max(500),
  variable: z.string().trim().min(1, '写下这一个变量').max(80),
});

const updateSchema = z.object({
  experimentId: z.string().uuid(),
  status: z.enum(['planned', 'running', 'done']),
  result: z.string().trim().max(2000).optional(),
});

export async function POST(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { workId } = await params;
  const raw: unknown = await request.json().catch(() => null);
  const parsed = createSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? '格式不对' }, { status: 400 });
  }
  try {
    const saved = await addGrowthExperiment({ ownerId, workId, ...parsed.data });
    return NextResponse.json({ experiment: { ...saved, createdAt: saved.createdAt.toISOString() } }, { status: 201 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '建立实验失败';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

export async function PATCH(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { workId } = await params;
  // DEBT-009：先确认路径里的作品归属，再把 workId 压进更新条件。
  try {
    await requireWork(ownerId, workId);
  } catch {
    return NextResponse.json({ error: '找不到这件作品' }, { status: 404 });
  }
  const raw: unknown = await request.json().catch(() => null);
  const parsed = updateSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? '格式不对' }, { status: 400 });
  }
  try {
    const { experimentId, status, result } = parsed.data;
    const saved = await updateGrowthExperiment(ownerId, experimentId, { status, result, workId });
    return NextResponse.json({ experiment: { ...saved, createdAt: saved.createdAt.toISOString() } });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '更新实验失败';
    return NextResponse.json({ error: msg }, { status: 404 });
  }
}
