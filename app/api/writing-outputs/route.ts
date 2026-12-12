import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { ProfileValidationError } from '@/lib/p11/profile';
import {
  createWritingOutput,
  listWritingOutputs,
  WritingOutputAccessError,
} from '@/lib/repo/writing-outputs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const createSchema = z.object({
  projectId: z.string().uuid(),
  title: z.string().trim().min(1).max(300),
  profile: z.unknown(),
  workflowStatus: z.string().trim().max(60).optional(),
});

export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const projectId = new URL(request.url).searchParams.get('projectId') ?? '';
  if (!UUID.test(projectId)) return NextResponse.json({ error: 'projectId 格式不正确' }, { status: 400 });
  try {
    return NextResponse.json({ outputs: await listWritingOutputs(ownerId, projectId) });
  } catch (error) {
    if (error instanceof WritingOutputAccessError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    throw error;
  }
}

export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const parsed = createSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? '请求格式不对' },
      { status: 400 },
    );
  }
  try {
    const created = await createWritingOutput(ownerId, {
      projectId: parsed.data.projectId,
      title: parsed.data.title,
      profile: parsed.data.profile,
      workflowStatus: parsed.data.workflowStatus,
    });
    return NextResponse.json(created, { status: 201 });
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
