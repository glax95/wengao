import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { listDiscoveryCandidates } from '@/lib/repo/p157-candidates';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** AI 选题库列表：默认新发现，支持状态/类型/来源筛选，owner 隔离。 */
export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const url = new URL(request.url);
  const status = url.searchParams.get('status') ?? undefined;
  const opportunityType = url.searchParams.get('opportunityType') ?? undefined;
  const sourceType = url.searchParams.get('sourceType') ?? undefined;
  const limit = Number(url.searchParams.get('limit') ?? 50);
  const candidates = await listDiscoveryCandidates(ownerId, {
    ...(status ? { status } : {}),
    ...(opportunityType ? { opportunityType } : {}),
    ...(sourceType ? { sourceType } : {}),
    limit: Number.isFinite(limit) ? limit : 50,
  });
  return NextResponse.json({ candidates });
}
