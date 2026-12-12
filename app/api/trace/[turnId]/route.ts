import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { traceByTurnId } from '@/lib/repo/trace';

/**
 * P8.10：按 turnId 查询一次逻辑操作的全链路（消息/任务/快照/交接/模型调用/思想对象）。
 * 只返回 id 与安全元数据；按 owner 隔离，跨 owner 查不到；不返回正文/Prompt/密钥。
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ turnId: string }> },
) {
  const ownerId = await requireOwnerId();
  const { turnId } = await params;
  if (!UUID.test(turnId)) {
    return NextResponse.json({ error: 'turnId 格式不正确' }, { status: 400 });
  }
  const trace = await traceByTurnId(ownerId, turnId);
  return NextResponse.json({ trace });
}
