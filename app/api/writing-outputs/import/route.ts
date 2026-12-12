import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { importWritingOutput } from '@/lib/repo/writing-outputs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 导入单个输出物 JSON；不触碰项目资产包，不接收 ownerId。 */
export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  try {
    const created = await importWritingOutput(ownerId, raw);
    return NextResponse.json(created, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : '输出文件校验失败';
    if (message.includes('找不到这本稿子')) {
      return NextResponse.json({ error: message }, { status: 404 });
    }
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
