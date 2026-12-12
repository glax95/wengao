import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import {
  deleteTopic,
  getTopic,
  listPossibleDuplicates,
  setTopicStatus,
  TopicAccessError,
  updateTopic,
} from '@/lib/repo/topics';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  const topic = await getTopic(ownerId, id);
  if (!topic) return NextResponse.json({ error: '找不到这条选题' }, { status: 404 });
  const duplicates = await listPossibleDuplicates(ownerId, topic.dedupeHash, topic.id);
  return NextResponse.json({ topic, possibleDuplicates: duplicates });
}

export async function PATCH(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  const raw: unknown = await request.json().catch(() => null);
  try {
    const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    if (typeof body.status === 'string') {
      const topic = await setTopicStatus(ownerId, id, body.status);
      return NextResponse.json({ topic });
    }
    const topic = await updateTopic(ownerId, id, raw);
    return NextResponse.json({ topic });
  } catch (error) {
    if (error instanceof TopicAccessError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    const message = error instanceof Error ? error.message : '选题更新失败';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

/** 删除必须有确认标记；仅清理选题自身与关联边，不碰任务与思想资产。 */
export async function DELETE(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  const raw: unknown = await request.json().catch(() => null);
  const confirmed =
    raw && typeof raw === 'object' && (raw as Record<string, unknown>).confirm === 'DELETE';
  if (!confirmed) {
    return NextResponse.json({ error: '请在确认框输入 DELETE 后再删除' }, { status: 400 });
  }
  try {
    await deleteTopic(ownerId, id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof TopicAccessError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    throw error;
  }
}
