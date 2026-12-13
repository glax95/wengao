import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getDailyEntryDetail, getEntryNeighbors, DailyEntryAccessError } from '@/lib/repo/daily-entries';
import { JournalDetailPanel } from '@/components/features/JournalDetailPanel';
import { ToolPageHeader } from '@/components/features/ToolPageHeader';

export const metadata: Metadata = { title: '这一笔' };

export default async function JournalEntryPage({ params }: { params: Promise<{ id: string }> }) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  let detail;
  let neighbors;
  try {
    detail = await getDailyEntryDetail(ownerId, id);
    neighbors = await getEntryNeighbors(ownerId, id);
  } catch (error) {
    if (error instanceof DailyEntryAccessError) notFound();
    throw error;
  }
  return (
    <main className="inst-shell">
      <ToolPageHeader eyebrow="JOURNAL / 这一笔" title="回看这一笔" description="原文永久保留，当前正文可编辑，改动有历史。" backTo="/journal" />
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
        <Link className="small" href="/journal">← 返回记录</Link>
        {neighbors.prev && <Link className="small" href={`/journal/${neighbors.prev.id}`}>上一笔（{neighbors.prev.localDate}）→</Link>}
        {neighbors.next && <Link className="small" href={`/journal/${neighbors.next.id}`}>下一笔（{neighbors.next.localDate}）→</Link>}
      </div>
      <JournalDetailPanel entry={{
        id: detail.entry.id,
        rawInput: detail.entry.rawInput,
        currentText: detail.entry.currentText,
        localDate: detail.entry.localDate,
        entryType: detail.entry.entryType,
        backfilled: detail.entry.backfilled,
        createdAt: detail.entry.createdAt.toISOString(),
        updatedAt: detail.entry.updatedAt.toISOString(),
        edits: detail.edits,
        relations: detail.relations,
      }} />
    </main>
  );
}
