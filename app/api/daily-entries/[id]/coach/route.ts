import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { runDailyCoach, listDailyCoachRuns, acceptSuggestedType, CoachAccessError } from '@/lib/repo/daily-coach';
import { DailyEntryAccessError } from '@/lib/repo/daily-entries';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

/** 按需整理：只在作者主动点击时调用，确定性实现不调模型、不产生 LLM 费用。 */
export async function POST(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  const raw: unknown = await request.json().catch(() => null);
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  try {
    if (body.action === 'acceptType' && typeof body.runId === 'string') {
      await acceptSuggestedType(ownerId, id, body.runId);
      return NextResponse.json({ ok: true });
    }
    const result = await runDailyCoach(ownerId, id);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    if (error instanceof CoachAccessError || error instanceof DailyEntryAccessError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    throw error;
  }
}

export async function GET(_request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  return NextResponse.json({ runs: await listDailyCoachRuns(ownerId, id) });
}
