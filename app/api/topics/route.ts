import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { createTopic, listTopics } from '@/lib/repo/topics';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const params = new URL(request.url).searchParams;
  const topics = await listTopics(ownerId, {
    status: params.get('status') ?? undefined,
    search: params.get('search') ?? undefined,
    includeArchived: params.get('includeArchived') === '1',
  });
  return NextResponse.json({ topics });
}

/** 快速记录：只接收原文，不要求形态/目的/渠道/项目；不调模型。 */
export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  try {
    const topic = await createTopic(ownerId, raw);
    return NextResponse.json({ topic }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : '选题保存失败';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
