'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ENTRY_TYPE_LABELS, type EntryType } from '@/lib/p13/shared';

const RELATION_OPTIONS = [
  { value: '', label: '全部关联状态' },
  { value: 'none', label: '未关联' },
  { value: 'topic', label: '已关联选题' },
  { value: 'idea_card', label: '已沉淀思想卡' },
  { value: 'writing_task', label: '已关联写作任务' },
];

/** P13.8.7 记录筛选：月份、关键词、类型、关联状态；全部由服务端执行。 */
export function JournalFilters({
  month,
  search = '',
  entryType = '',
  relation = '',
}: {
  month: string;
  search?: string;
  entryType?: string;
  relation?: string;
}) {
  const router = useRouter();
  const [keyword, setKeyword] = useState(search);

  function apply(patch: Record<string, string>) {
    const sp = new URLSearchParams();
    const base: Record<string, string> = { month };
    if (entryType) base.entryType = entryType;
    if (relation) base.relation = relation;
    if (keyword.trim()) base.search = keyword.trim();
    for (const [k, v] of Object.entries({ ...base, ...patch })) if (v) sp.set(k, v);
    router.push(`/journal?${sp.toString()}`);
  }

  return (
    <form
      onSubmit={(e) => { e.preventDefault(); apply({}); }}
      style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}
      aria-label="记录筛选"
    >
      <input
        className="input"
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
        placeholder="搜正文关键词"
        aria-label="搜索关键词"
        style={{ flex: 1, minWidth: 160 }}
      />
      <select
        className="input"
        value={entryType}
        onChange={(e) => apply({ entryType: e.target.value })}
        aria-label="按类型筛选"
        style={{ width: 'auto' }}
      >
        <option value="">全部类型</option>
        {(Object.entries(ENTRY_TYPE_LABELS) as [EntryType, string][]).map(([id, label]) => (
          <option key={id} value={id}>{label}</option>
        ))}
      </select>
      <select
        className="input"
        value={relation}
        onChange={(e) => apply({ relation: e.target.value })}
        aria-label="按关联状态筛选"
        style={{ width: 'auto' }}
      >
        {RELATION_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <button type="submit" className="btn">搜索</button>
    </form>
  );
}
