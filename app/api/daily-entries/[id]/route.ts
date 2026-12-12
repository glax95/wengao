import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { updateDailyEntry, deleteDailyEntry, DailyEntryAccessError } from '@/lib/repo/daily-entries';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

/** 编辑当前正文/类型；原文 rawInput 永久保留，不在此改动。 */
export async function PATCH(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  const raw: unknown = await request.json().catch(() => null);
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  try {
    const entry = await updateDailyEntry(ownerId, id, {
      ...(typeof body.currentText === 'string' ? { currentText: body.currentText } : {}),
      ...(typeof body.entryType === 'string' ? { entryType: body.entryType } : {}),
    });
    return NextResponse.json({ entry });
  } catch (error) {
    if (error instanceof DailyEntryAccessError) return NextResponse.json({ error: error.message }, { status: 404 });
    throw error;
  }
}

/** 软删除；不删除任何关联对象。 */
export async function DELETE(_request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  try {
    await deleteDailyEntry(ownerId, id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof DailyEntryAccessError) return NextResponse.json({ error: error.message }, { status: 404 });
    throw error;
  }
}
