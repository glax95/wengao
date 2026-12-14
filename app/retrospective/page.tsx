import type { Metadata } from 'next';
import Link from 'next/link';
import { ToolPageHeader } from '@/components/features/ToolPageHeader';
import { RetrospectivePanel } from '@/components/features/RetrospectivePanel';

export const metadata: Metadata = { title: '思想复盘' };

export default function RetrospectivePage() {
  return (
    <main className="inst-shell">
      <ToolPageHeader
        eyebrow="RETROSPECTIVE / 长期思想复盘"
        title="思想复盘"
        description="从更长时间跨度看主题、观点关系、变化和未解问题。这里不替你下结论，也不给成长打分。"
        backTo="/"
      />
      <p className="small muted" style={{ marginBottom: 12 }}>
        与 <Link href="/journal/weekly">每周回顾</Link> 不同：周回顾看“近期记录了什么”，思想复盘看“长期在思考什么、如何变化”。
      </p>
      <RetrospectivePanel />
    </main>
  );
}
