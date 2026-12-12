'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { topicStatusLabel } from '@/lib/p12/topic-status';
import { describeFailure, readJsonSafe } from '@/lib/http/read-json-safe';

export type TopicView = {
  id: string;
  rawInput: string;
  title: string;
  status: string;
  sourceType: string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  linkCount: number;
};

/** P12.1 选题库列表：状态筛选 / 搜索 / 最近更新排序 / 快速改状态。 */
export function TopicList({ initialTopics }: { initialTopics: TopicView[] }) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [topics, setTopics] = useState(initialTopics);
  const [notice, setNotice] = useState('');

  async function refresh(status: string, search: string) {
    const params = new URLSearchParams();
    if (status) params.set('status', status);
    if (search) params.set('search', search);
    const res = await fetch(`/api/topics?${params}`);
    const result = await readJsonSafe<{ topics?: TopicView[] }>(res);
    if (result.ok) setTopics(result.data.topics ?? []);
  }

  function search(event: FormEvent) {
    event.preventDefault();
    void refresh('', query);
  }

  async function changeStatus(id: string, status: string) {
    setNotice('');
    const res = await fetch(`/api/topics/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    const result = await readJsonSafe<{ error?: string }>(res);
    if (!result.ok) { setNotice(describeFailure(result)); return; }
    if (result.data.error) { setNotice(result.data.error); return; }
    router.refresh();
    await refresh('', query);
  }

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <form onSubmit={search} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input className="input" placeholder="搜索标题、原文、核心问题" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button type="submit" className="btn btn-quiet">搜索</button>
        <button type="button" className="btn btn-quiet" onClick={() => { setQuery(''); void refresh('', ''); }}>清除</button>
      </form>
      {notice && <p className="small" role="status">{notice}</p>}
      {topics.length === 0 && <p className="small muted">还没有选题。上方记一句想法就能开始。</p>}
      {topics.map((topic) => (
        <article key={topic.id} className="card card-tight" style={{ padding: 14, display: 'grid', gap: 8 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
            <Link href={`/topics/${topic.id}`} className="small" style={{ fontWeight: 600 }}>
              {topic.title || topic.rawInput.slice(0, 60)}
            </Link>
            <span className="badge" style={{ fontSize: 10 }}>{topicStatusLabel(topic.status)}</span>
            <span className="tiny muted">{topic.sourceType} · {topic.linkCount} 个任务</span>
          </div>
          <p className="tiny muted" style={{ whiteSpace: 'pre-wrap' }}>{topic.rawInput.slice(0, 200)}</p>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {['inbox', 'developing', 'selected', 'paused'].map((status) => (
              <button
                key={status}
                type="button"
                className="btn btn-quiet"
                data-active={topic.status === status}
                onClick={() => void changeStatus(topic.id, status)}
              >
                {topicStatusLabel(status)}
              </button>
            ))}
          </div>
        </article>
      ))}
    </div>
  );
}
