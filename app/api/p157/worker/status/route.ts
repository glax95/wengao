import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { getWorkerStatus } from '@/lib/p157/worker-lease';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** P16 §2.6#4：页面读取真实租约与心跳，不根据是否访问过选题雷达猜测后台是否在跑。 */
export async function GET() {
  await requireOwnerId();
  const status = await getWorkerStatus();
  return NextResponse.json({
    ...status,
    message: status.healthy
      ? '后台发现正在运行'
      : '后台发现未运行或租约已过期；新内容会保存，但暂不会被自动扫描',
  });
}
