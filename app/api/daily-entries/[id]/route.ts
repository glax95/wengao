import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import {
  getDailyEntryDetail, updateDailyEntry, deleteDailyEntry,
  DailyEntryAccessError, EntryVersionConflictError,
} from '@/lib/repo/daily-entries';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

/** 详情：原文、当前正文与编辑历史，跨 owner 返回 404。 */
export async function GET(_request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  try {
    return NextResponse.json(await getDailyEntryDetail(ownerId, id));
  } catch (error) {
    if (error instanceof DailyEntryAccessError) return NextResponse.json({ error: error.message }, { status: 404 });
    throw error;
  }
}

/**
 * 编辑当前正文/类型；原文 rawInput 永久保留，不在此改动。
 * P13.8.2：expectedVersion 不符时返回 409，绝不静默覆盖别人先保存的内容。
 */
export async function PATCH(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  const raw: unknown = await request.json().catch(() => null);
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  try {
    const entry = await updateDailyEntry(ownerId, id, {
      ...(typeof body.currentText === 'string' ? { currentText: body.currentText } : {}),
      ...(typeof body.entryType === 'string' ? { entryType: body.entryType } : {}),
      ...(typeof body.expectedVersion === 'number' ? { expectedVersion: body.expectedVersion } : {}),
    });
    return NextResponse.json({ entry });
  } catch (error) {
    if (error instanceof EntryVersionConflictError) {
      // 冲突回 409 并附当前版本提示，客户端据此提示「刷新后重试」。
      return NextResponse.json({ error: error.message, conflict: 'version' }, { status: 409 });
    }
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
