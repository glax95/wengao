'use client';
import Link from 'next/link';
import { ENTRY_TYPE_LABELS } from '@/lib/p13/shared';

export type JournalView = {
  id: string;
  rawInput: string;
  currentText: string;
  localDate: string;
  entryType: string;
  backfilled: boolean;
  createdAt: string;
  /** P13.8.7 关联数，列表里显示是否已连接资产 */
  relationCount?: number;
};

/** P13.1 记录列表：按日期倒序，显示原文与派生区分，链接详情。 */
export function JournalList({ entries }: { entries: JournalView[] }) {
  if (entries.length === 0) {
    return <p className="small muted">还没有记录。今天留下一笔就好，哪怕只有一句话。</p>;
  }
  return (
    <div style={{ display: 'grid', gap: 10 }}>
      {entries.map((entry) => (
        <article key={entry.id} className="card card-tight" style={{ padding: 14 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 6 }}>
            <span className="badge">{entry.localDate}</span>
            {entry.entryType && <span className="badge">{ENTRY_TYPE_LABELS[entry.entryType as keyof typeof ENTRY_TYPE_LABELS] ?? entry.entryType}</span>}
            {entry.backfilled && <span className="badge badge-warn">补录</span>}
            {(entry.relationCount ?? 0) > 0 && <span className="badge">已关联 {entry.relationCount}</span>}
          </div>
          <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{entry.currentText}</p>
          <p className="small muted" style={{ marginTop: 8 }}>
            <Link href={`/journal/${entry.id}`}>查看与编辑 →</Link>
            <span> · 写于 {new Date(entry.createdAt).toLocaleString('zh-CN')}</span>
          </p>
        </article>
      ))}
    </div>
  );
}
