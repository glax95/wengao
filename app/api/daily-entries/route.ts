import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import {
  createDailyEntry, listDailyEntries, entryCalendar,
  DailyEntryAccessError, EntryIdempotencyConflictError,
} from '@/lib/repo/daily-entries';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 列表（P13.8.7）：服务端游标分页 + 月份/类型/关键词/关联状态筛选。
 * 返回 hasMore 与 nextCursor，客户端据此继续翻页，不会漏掉更早记录。
 */
export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const params = new URL(request.url).searchParams;
  if (params.get('calendar') === '1') {
    const from = params.get('from') ?? '';
    const to = params.get('to') ?? '';
    return NextResponse.json({ calendar: await entryCalendar(ownerId, from, to) });
  }
  const limit = Math.max(1, Math.min(100, Number(params.get('limit') ?? 30)));
  const relation = params.get('relation');
  const offset = Math.max(0, Number(params.get('offset') ?? 0));

  const entries = await listDailyEntries(ownerId, {
    limit: limit + 1,
    ...(params.get('date') ? { date: params.get('date') as string } : {}),
    ...(params.get('entryType') ? { entryType: params.get('entryType') as string } : {}),
    ...(params.get('search') ? { search: params.get('search') as string } : {}),
    ...(params.get('month') ? { month: params.get('month') as string } : {}),
    ...(relation ? { relationFilter: relation as 'none' | 'topic' | 'idea_card' | 'writing_task' } : {}),
    ...(params.get('trash') === '1' ? { includeDeleted: true } : {}),
    offset: Number.isFinite(offset) ? offset : 0,
  });

  const hasMore = entries.length > limit;
  const page = hasMore ? entries.slice(0, limit) : entries;
  return NextResponse.json({
    entries: page,
    hasMore,
    // 下一页偏移量；null 表示已到末尾
    nextOffset: hasMore ? offset + limit : null,
  });
}

/**
 * 保存每日一笔：只接原文，不调模型。
 * P13.8.2 结果语义（客户端据此区分四种状态）：
 * - 201 created：本次新建成功；
 * - 200 idempotent_replay：同键同内容的重试，服务端早已保存成功；
 * - 409 conflict：同键不同内容，必须换新请求键重存，不能宣称保存成功；
 * - 400：输入或日期不合法。
 */
export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  try {
    const result = await createDailyEntry(ownerId, raw);
    return NextResponse.json(
      { entry: result.entry, outcome: result.outcome },
      { status: result.outcome === 'created' ? 201 : 200 },
    );
  } catch (error) {
    if (error instanceof EntryIdempotencyConflictError) {
      return NextResponse.json(
        { error: error.message, conflict: 'idempotency', existingEntryId: error.existingId },
        { status: 409 },
      );
    }
    if (error instanceof DailyEntryAccessError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
}
