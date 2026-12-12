import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import {
  addEntryRelation, removeEntryRelation, listEntryRelations, RelationAccessError,
} from '@/lib/repo/daily-entry-relations';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  return NextResponse.json({ relations: await listEntryRelations(ownerId, id) });
}

/** 建立关联：两端同 owner 校验；解除用 DELETE ?relationId=，只删关联行。 */
export async function POST(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  const raw: unknown = await request.json().catch(() => null);
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  try {
    const relation = await addEntryRelation(
      ownerId, id, body.targetKind, String(body.targetId ?? ''),
      typeof body.relationNote === 'string' ? body.relationNote : '',
    );
    return NextResponse.json({ relation }, { status: 201 });
  } catch (error) {
    if (error instanceof RelationAccessError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
}

export async function DELETE(request: Request, _ctx: Ctx) {
  const ownerId = await requireOwnerId();
  const relationId = new URL(request.url).searchParams.get('relationId') ?? '';
  try {
    await removeEntryRelation(ownerId, relationId);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof RelationAccessError) return NextResponse.json({ error: error.message }, { status: 404 });
    throw error;
  }
}
