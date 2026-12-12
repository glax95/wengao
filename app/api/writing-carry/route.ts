import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { getCarrySnapshot } from '@/lib/repo/writing-carry';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** P13.5 首页接力：一个继续项、一个可忽略的最小动作，全部来自真实写作任务。 */
export async function GET() {
  const ownerId = await requireOwnerId();
  const snapshot = await getCarrySnapshot(ownerId);
  return NextResponse.json(snapshot);
}
