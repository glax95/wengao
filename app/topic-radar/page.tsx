import type { Metadata } from 'next';
import Link from 'next/link';
import { ToolPageHeader } from '@/components/features/ToolPageHeader';
import { TopicRadarPanel } from '@/components/features/TopicRadarPanel';

export const metadata: Metadata = { title: 'AI 选题库' };

export default function TopicRadarPage() {
  return (
    <main className="inst-shell">
      <ToolPageHeader
        eyebrow="TOPIC RADAR / AI 主动发现"
        title="AI 选题库"
        description="AI 从你已有的记录、知识、思想资产和作品中主动发现创作机会。每条候选都有证据，采用权始终在你。"
        backTo="/"
      />
      <p className="small muted" style={{ marginBottom: 12 }}>
        与 <Link href="/topics">我的选题库</Link> 不同：这里管理 AI 发现的候选；你确认后才进入正式选题与写作流程。
      </p>
      <TopicRadarPanel />
    </main>
  );
}
