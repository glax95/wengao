import type { Metadata } from 'next';
import Link from 'next/link';
import { requireOwnerId } from '@/lib/auth/session';
import { listDailyEntries, entryStats, getOwnerTimezone } from '@/lib/repo/daily-entries';
import { habitStats, derivationStats } from '@/lib/repo/habits';
import { currentLocalMonth, monthBounds, shiftMonth } from '@/lib/p13/shared';
import { DailyCapture } from '@/components/features/DailyCapture';
import { JournalList, type JournalView } from '@/components/features/JournalList';
import { JournalCalendar } from '@/components/features/JournalCalendar';
import { JournalFilters } from '@/components/features/JournalFilters';
import { ContextHelp } from '@/components/features/ContextHelp';
import { ToolPageHeader } from '@/components/features/ToolPageHeader';

export const metadata: Metadata = { title: '我的记录' };

const PAGE_SIZE = 30;

/**
 * 我的记录（P13.8.7）：游标分页 + 月份浏览 + 关键词/类型/关联筛选。
 * 月份按 owner 时区计算，不用 UTC 月份；列表只取预览，详情页加载完整正文。
 */
export default async function JournalPage({
  searchParams,
}: {
  searchParams: Promise<{
    date?: string; search?: string; month?: string; entryType?: string;
    relation?: string; offset?: string; trash?: string;
  }>;
}) {
  const ownerId = await requireOwnerId();
  const params = await searchParams;
  const tz = await getOwnerTimezone(ownerId);
  const month = params.month && /^\d{4}-\d{2}$/.test(params.month) ? params.month : currentLocalMonth(tz);

  const offset = Number(params.offset ?? 0);
  const safeOffset = Number.isFinite(offset) && offset > 0 ? Math.min(Math.floor(offset), 100000) : 0;

  const [rows, stats, habits, derivation] = await Promise.all([
    listDailyEntries(ownerId, {
      limit: PAGE_SIZE + 1, // 多取一条用于判断是否还有下一页
      ...(params.date ? { date: params.date } : {}),
      ...(params.search ? { search: params.search } : {}),
      ...(params.entryType ? { entryType: params.entryType } : {}),
      ...(params.relation ? { relationFilter: params.relation as 'none' | 'topic' | 'idea_card' | 'writing_task' } : {}),
      // 指定具体日期时不再按月份过滤，否则两者会互相排斥
      ...(!params.date ? { month } : {}),
      ...(params.trash === '1' ? { includeDeleted: true } : {}),
      offset: safeOffset,
    }),
    entryStats(ownerId),
    habitStats(ownerId),
    derivationStats(ownerId),
  ]);

  const hasMore = rows.length > PAGE_SIZE;
  const visible = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
  

  const entries: JournalView[] = visible.map((r) => ({
    id: r.id,
    rawInput: r.currentText,
    currentText: r.currentText,
    localDate: r.localDate,
    entryType: r.entryType,
    backfilled: r.backfilled,
    createdAt: r.createdAt,
    relationCount: r.relationCount,
  }));

  const { from, to } = monthBounds(month);
  const linkQuery = (patch: Record<string, string | undefined>) => {
    const sp = new URLSearchParams();
    const base: Record<string, string | undefined> = {
      month,
      search: params.search,
      entryType: params.entryType,
      relation: params.relation,
      date: params.date,
      trash: params.trash,
      ...patch,
    };
    for (const [k, v] of Object.entries(base)) if (v) sp.set(k, v);
    const qs = sp.toString();
    return qs ? `/journal?${qs}` : '/journal';
  };

  return (
    <main className="inst-shell">
      <ToolPageHeader eyebrow="JOURNAL / 每日一笔" title="我的记录" description="每天留下一笔。这些记录正在慢慢形成你的思想积累。" backTo="/" />
      <ContextHelp id="journal" title="关于每日记录">一句话也可以保存。原文永久保留，AI 整理不会覆盖它。一天写几笔都可以，日历只记这一天。</ContextHelp>

      <section className="inst-section" aria-labelledby="journal-capture-title">
        <div className="inst-section-head">
          <span className="inst-k">TODAY / 现在就记</span>
          <h2 id="journal-capture-title">今天，留下一笔。</h2>
        </div>
        <DailyCapture />
      </section>

      <section className="inst-section" aria-labelledby="journal-stats-title">
        <div className="inst-section-head">
          <span className="inst-k">RHYTHM / 温和的节奏</span>
          <h2 id="journal-stats-title">你的积累</h2>
          <p>记录与写作分开统计。漏记一天也没关系，随时可以继续。</p>
        </div>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <span className="badge">累计 {stats.totalEntries} 笔</span>
          <span className="badge">有记录 {habits.recordedDays} 天</span>
          <span className="badge">写作推进 {habits.writingDays} 天</span>
          <span className="badge">近 7 天 {habits.last7RecordDays} 天有记录</span>
          <span className="badge">发展出选题 {derivation.topicsFromEntries}</span>
        </div>
        {stats.todayRecorded && <p className="small" style={{ marginTop: 8 }}>今天已经留下一笔。</p>}
      </section>

      <section className="inst-section" aria-labelledby="journal-history-title">
        <div className="inst-section-head">
          <span className="inst-k">HISTORY / 回看</span>
          <h2 id="journal-history-title">{month.replace('-', ' 年 ')} 月</h2>
          <p>
            共 {from} 至 {to}。可以换月份、搜关键词，也能按类型或关联状态筛。
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
          <Link className="btn btn-quiet" href={linkQuery({ month: shiftMonth(month, -1), offset: undefined })}>
            ← 上一月
          </Link>
          <Link className="btn btn-quiet" href={linkQuery({ month: shiftMonth(month, 1), offset: undefined })}>
            下一月 →
          </Link>
          <Link className="btn btn-quiet" href={linkQuery({ month: currentLocalMonth(tz), offset: undefined })}>
            回到本月
          </Link>
          {params.trash === '1' ? (
            <Link className="btn btn-quiet" href={linkQuery({ trash: undefined, offset: undefined })}>← 返回正常记录</Link>
          ) : (
            <Link className="btn btn-quiet" href={linkQuery({ trash: '1', offset: undefined })}>回收站</Link>
          )}
        </div>

        <JournalFilters
          month={month}
          {...(params.search ? { search: params.search } : {})}
          {...(params.entryType ? { entryType: params.entryType } : {})}
          {...(params.relation ? { relation: params.relation } : {})}
        />

        <div style={{ marginTop: 14 }}>
          <JournalCalendar year={Number(month.slice(0, 4))} month={Number(month.slice(5, 7))} />
        </div>

        <div style={{ marginTop: 14 }}>
          <JournalList entries={entries} />
        </div>

        <div style={{ display: 'flex', gap: 10, marginTop: 14, flexWrap: 'wrap', alignItems: 'center' }}>
          {visible.length === 0 && <span className="small muted">这个范围内还没有记录。</span>}
          {hasMore && (
            <Link
              className="btn btn-quiet"
              href={linkQuery({ offset: String(safeOffset + PAGE_SIZE) })}
            >
              更早的记录 →
            </Link>
          )}
        </div>

        <p className="small muted" style={{ marginTop: 12 }}>
          <Link href="/journal/weekly">生成每周回顾 →</Link>
        </p>
      </section>
    </main>
  );
}
