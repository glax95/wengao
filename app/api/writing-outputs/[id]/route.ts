import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { ProfileValidationError } from '@/lib/p11/profile';
import { listOutputBlocks } from '@/lib/repo/output-blocks';
import {
  createProfileVersion,
  getLatestProfile,
  getWritingOutput,
  updateWritingOutputMeta,
  WritingOutputAccessError,
} from '@/lib/repo/writing-outputs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const patchSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  workflowStatus: z.string().trim().max(60).optional(),
  archivedAt: z.string().datetime().nullable().optional(),
  profile: z.unknown().optional(),
});

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: 'id 格式不正确' }, { status: 400 });
  try {
    const output = await getWritingOutput(ownerId, id);
    if (!output) return NextResponse.json({ error: '找不到该写作输出' }, { status: 404 });
    return NextResponse.json({
      output,
      profile: await getLatestProfile(ownerId, id),
      blocks: await listOutputBlocks(ownerId, id),
    });
  } catch (error) {
    if (error instanceof WritingOutputAccessError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    throw error;
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: 'id 格式不正确' }, { status: 400 });
  const raw: unknown = await request.json().catch(() => null);
  const parsed = patchSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? '请求格式不对' },
      { status: 400 },
    );
  }
  const rawArchivedAt = parsed.data.archivedAt;
  const archivedAt = rawArchivedAt === undefined || rawArchivedAt === null
    ? rawArchivedAt
    : new Date(rawArchivedAt);
  try {
    const result = parsed.data.profile !== undefined
      ? await createProfileVersion(ownerId, id, parsed.data.profile)
      : await updateWritingOutputMeta(ownerId, id, {
          title: parsed.data.title,
          workflowStatus: parsed.data.workflowStatus,
          archivedAt,
        });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ProfileValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof WritingOutputAccessError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    throw error;
  }
}
