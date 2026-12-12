import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { deriveTaskFromTopic, listTopicTasks, TopicTaskError } from '@/lib/repo/topic-tasks';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  return NextResponse.json({ tasks: await listTopicTasks(ownerId, id) });
}

/** 一题多作：每次调用创建独立任务，复用 P11 Profile 与不可变快照。 */
export async function POST(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  const raw: unknown = await request.json().catch(() => null);
  try {
    const created = await deriveTaskFromTopic(ownerId, id, raw);
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    if (error instanceof TopicTaskError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
