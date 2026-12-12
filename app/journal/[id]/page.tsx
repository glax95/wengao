import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getDailyEntryDetail, DailyEntryAccessError } from '@/lib/repo/daily-entries';
import { JournalDetailPanel } from '@/components/features/JournalDetailPanel';
import { ToolPageHeader } from '@/components/features/ToolPageHeader';

export const metadata: Metadata = { title: '这一笔' };

export default async function JournalEntryPage({ params }: { params: Promise<{ id: string }> }) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  let detail;
  try {
    detail = await getDailyEntryDetail(ownerId, id);
  } catch (error) {
    if (error instanceof DailyEntryAccessError) notFound();
    throw error;
  }
  return (
    <main className="inst-shell">
      <ToolPageHeader eyebrow="JOURNAL / 这一笔" title="回看这一笔" description="原文永久保留，当前正文可编辑，改动有历史。" backTo="/journal" />
      <p className="small" style={{ marginBottom: 12 }}><Link href="/journal">← 返回记录</Link></p>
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
