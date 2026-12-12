import type { Metadata } from 'next';
import { requireOwnerId } from '@/lib/auth/session';
import { listTopics } from '@/lib/repo/topics';
import { countTopicsByStatus } from '@/lib/repo/topics';
import { topicStatusLabel, MAIN_LIST_STATUSES } from '@/lib/p12/topic-status';
import { TopicCapture } from '@/components/features/TopicCapture';
import { TopicDiscoveryPanel } from '@/components/features/TopicDiscoveryPanel';
import { ContextHelp } from '@/components/features/ContextHelp';
import { TopicList, type TopicView } from '@/components/features/TopicList';
import { ToolPageHeader } from '@/components/features/ToolPageHeader';

export const metadata: Metadata = { title: '选题库' };

export default async function TopicsPage() {
  const ownerId = await requireOwnerId();
  const [rows, counts] = await Promise.all([
    listTopics(ownerId),
    countTopicsByStatus(ownerId),
  ]);
  const topics: TopicView[] = rows.map((row) => ({
    id: row.id,
    rawInput: row.rawInput,
    title: row.title,
    status: row.status,
    sourceType: row.sourceType,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    archivedAt: row.archivedAt?.toISOString() ?? null,
    linkCount: 0,
  }));

  return (
    <section style={{ marginTop: 18, display: 'grid', gap: 14 }}>
      <ToolPageHeader
        eyebrow="TOPICS / 选题发现"
        title="选题库"
        description="先记想法，再决定要不要写。这里的东西还不是作品，也不会自动变成作品。"
        backTo="/"
      />
      <div className="card card-tight" style={{ padding: 14, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        {MAIN_LIST_STATUSES.map((status) => (
          <span key={status} className="badge" style={{ fontSize: 11 }}>
            {topicStatusLabel(status)} {counts[status]}
          </span>
        ))}
      </div>
      <ContextHelp id="topics-status" title="选题状态">
        待整理、打磨中、已入选、创作中、暂缓是五个工作分组；归档默认不显示。
        想法记录与正式写作是两件事，随手记一句不会启动任何创作任务。
      </ContextHelp>
      <TopicCapture />
      <TopicDiscoveryPanel />
      <TopicList initialTopics={topics} />
    </section>
  );
}
