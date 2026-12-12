import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import {
  createDailyEntry, listDailyEntries, entryCalendar, DailyEntryAccessError,
} from '@/lib/repo/daily-entries';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 列表：按本地日期倒序；支持按日/类型/搜索筛选。日历由 ?calendar=1&from=&to= 返回。 */
export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const params = new URL(request.url).searchParams;
  if (params.get('calendar') === '1') {
    const from = params.get('from') ?? '';
    const to = params.get('to') ?? '';
    return NextResponse.json({ calendar: await entryCalendar(ownerId, from, to) });
  }
  const date = params.get('date');
  const entryType = params.get('entryType');
  const search = params.get('search');
  const entries = await listDailyEntries(ownerId, {
    ...(date ? { date } : {}),
    ...(entryType ? { entryType } : {}),
    ...(search ? { search } : {}),
    limit: Number(params.get('limit') ?? 60),
  });
  return NextResponse.json({ entries });
}

/** 保存每日一笔：只接原文，不调模型；requestKey 保证重试幂等。 */
export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  try {
    const entry = await createDailyEntry(ownerId, raw);
    return NextResponse.json({ entry }, { status: 201 });
  } catch (error) {
    if (error instanceof DailyEntryAccessError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
}
