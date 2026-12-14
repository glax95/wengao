import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { getJob, cancelJob, reapStaleJobs, retryJob } from '@/lib/p15/jobs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 查询单个任务状态（错误、重试可见）。 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const ownerId = await requireOwnerId();
  const { id } = await context.params;
  const job = await getJob(ownerId, id);
  if (!job) return NextResponse.json({ error: '任务不存在或无权访问' }, { status: 404 });
  // 查询时顺带回收僵尸任务，使状态可见。
  await reapStaleJobs();
  const fresh = await getJob(ownerId, id);
  return NextResponse.json({ job: fresh ?? job });
}

/** 用户重试失败任务：清空错误与退避；仅 failed 状态可重试。 */
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  const ownerId = await requireOwnerId();
  const { id } = await context.params;
  const job = await retryJob(ownerId, id);
  if (!job) return NextResponse.json({ error: '任务不存在、不可重试或无权访问' }, { status: 404 });
  return NextResponse.json({ job }, { status: 202 });
}

/** 取消未完成任务；已完成/已失败的任务不可取消。 */
export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  const ownerId = await requireOwnerId();
  const { id } = await context.params;
  const job = await cancelJob(ownerId, id);
  if (!job) return NextResponse.json({ error: '任务不存在、已完成或无权访问' }, { status: 404 });
  return NextResponse.json({ job });
}
