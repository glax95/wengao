import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { saveReviewHighlightAsTopic, ReviewAccessError } from '@/lib/repo/weekly-reviews';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

/** 作者主动确认才把潜在选题保存到 P12；带 Daily Entry 来源，不自动开题。 */
export async function POST(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  const raw: unknown = await request.json().catch(() => null);
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  try {
    const result = await saveReviewHighlightAsTopic(ownerId, id, Number(body.highlightIndex ?? -1));
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    if (error instanceof ReviewAccessError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
