import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { habitStats, derivationStats, todayEntryStatus } from '@/lib/repo/habits';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 习惯统计：记录日/写作日分开、7/30 天分布、真实关联指标，全部来自实际数据。 */
export async function GET() {
  const ownerId = await requireOwnerId();
  const [stats, derivation, today] = await Promise.all([
    habitStats(ownerId), derivationStats(ownerId), todayEntryStatus(ownerId),
  ]);
  return NextResponse.json({ ...stats, ...derivation, today });
}
