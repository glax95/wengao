import type { Metadata } from 'next';
import Link from 'next/link';
import { requireOwnerId } from '@/lib/auth/session';
import { listDailyEntries, entryStats } from '@/lib/repo/daily-entries';
import { habitStats, derivationStats } from '@/lib/repo/habits';
import { DailyCapture } from '@/components/features/DailyCapture';
import { JournalList, type JournalView } from '@/components/features/JournalList';
import { JournalCalendar } from '@/components/features/JournalCalendar';
import { ContextHelp } from '@/components/features/ContextHelp';
import { ToolPageHeader } from '@/components/features/ToolPageHeader';

export const metadata: Metadata = { title: '我的记录' };

export default async function JournalPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; search?: string }>;
}) {
  const ownerId = await requireOwnerId();
  const params = await searchParams;
  const [rows, stats, habits, derivation] = await Promise.all([
    listDailyEntries(ownerId, {
      ...(params.date ? { date: params.date } : {}),
      ...(params.search ? { search: params.search } : {}),
    }),
    entryStats(ownerId),
    habitStats(ownerId),
    derivationStats(ownerId),
  ]);
  const entries: JournalView[] = rows.map((r) => ({
    id: r.id,
    rawInput: r.rawInput,
    currentText: r.currentText,
    localDate: r.localDate,
    entryType: r.entryType,
    backfilled: r.backfilled,
    createdAt: r.createdAt.toISOString(),
  }));
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;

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
          <h2 id="journal-history-title">最近记录</h2>
        </div>
        <JournalCalendar year={year} month={month} />
        <div style={{ marginTop: 14 }}>
          <JournalList entries={entries} />
        </div>
        <p className="small muted" style={{ marginTop: 12 }}>
          <Link href="/journal/weekly">生成每周回顾 →</Link>
        </p>
      </section>
    </main>
  );
}
