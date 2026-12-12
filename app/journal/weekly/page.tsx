import type { Metadata } from 'next';
import Link from 'next/link';
import { requireOwnerId } from '@/lib/auth/session';
import { listWeeklyReviews } from '@/lib/repo/weekly-reviews';
import { WeeklyReviewPanel } from '@/components/features/WeeklyReviewPanel';
import { ToolPageHeader } from '@/components/features/ToolPageHeader';

export const metadata: Metadata = { title: '每周回顾' };

export default async function WeeklyReviewPage() {
  const ownerId = await requireOwnerId();
  const reviews = await listWeeklyReviews(ownerId);
  return (
    <main className="inst-shell">
      <ToolPageHeader eyebrow="JOURNAL / WEEKLY" title="每周回顾" description="看见重复的主题和待解答的问题，不替你下结论。" backTo="/journal" />
      <p className="small" style={{ marginBottom: 12 }}><Link href="/journal">← 返回记录</Link></p>
      <WeeklyReviewPanel />
      {reviews.length > 0 && (
        <section className="card card-tight" style={{ padding: 16, marginTop: 16 }}>
          <p className="eyebrow">HISTORY / 历史回顾</p>
          {reviews.map((r) => (
            <p key={r.id} className="small muted">
              {r.weekStart} 至 {r.weekEnd} · 第 {r.version} 版 · {r.insufficient ? '内容不足' : `${(r.highlights as unknown[]).length} 条要点`}
            </p>
          ))}
        </section>
      )}
    </main>
  );
}
