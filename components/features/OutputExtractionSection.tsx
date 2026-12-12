'use client';

import { useEffect, useState } from 'react';
import { ExtractionPanel } from '@/components/features/ExtractionPanel';
import { describeFailure, readJsonSafe } from '@/lib/http/read-json-safe';

/**
 * P11.4b 输出页沉淀入口：按当前选中的作品 / 正文块把正文交给 ExtractionPanel。
 * projectId 一律由页面透传，页面不硬编码；正文块走既有 blocks 接口，不新增依赖。
 */

type OutputOption = { id: string; title: string; contentFormLabel: string };
type BlockOption = { id: string; title: string; content: string; blockType: string };

export function OutputExtractionSection({
  projectId,
  outputs,
}: {
  projectId: string;
  outputs: OutputOption[];
}) {
  const [outputId, setOutputId] = useState(outputs[0]?.id ?? '');
  const [blocks, setBlocks] = useState<BlockOption[]>([]);
  const [blockId, setBlockId] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!outputId) {
      setBlocks([]);
      setBlockId('');
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/writing-outputs/${outputId}/blocks`);
        const result = await readJsonSafe<{ blocks?: BlockOption[]; error?: string }>(res);
        if (cancelled) return;
        if (!result.ok) {
          setBlocks([]);
          setBlockId('');
          setNotice(describeFailure(result));
          return;
        }
        const rows = result.data.blocks ?? [];
        setBlocks(rows);
        setBlockId(rows[rows.length - 1]?.id ?? '');
        setNotice(rows.length === 0 ? '这个作品还没有正文块，先在上面添加一段正文再沉淀。' : '');
      } catch {
        if (cancelled) return;
        setBlocks([]);
        setBlockId('');
        setNotice('网络错误，请重试');
      }
    })();
    return () => { cancelled = true; };
  }, [outputId]);

  const selectedOutput = outputs.find((o) => o.id === outputId) ?? null;
  const selectedBlock = blocks.find((b) => b.id === blockId) ?? null;

  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <div className="card card-tight" style={{ padding: 16, display: 'grid', gap: 10 }}>
        <span className="inst-k">SOURCE / 选一稿来沉淀</span>
        <p className="tiny muted" style={{ lineHeight: 1.7 }}>
          选作品与其中一段正文，提取出的候选都带原文位置；确认后才进思想资产，可跨项目复用。
        </p>
        {outputs.length === 0
          ? <p className="small muted">还没有内容作品，先在上方创建作品并写入正文。</p>
          : (
            <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
              <label className="field">
                作品
                <select className="input" value={outputId} onChange={(e) => setOutputId(e.target.value)} aria-label="选择作品">
                  {outputs.map((o) => (
                    <option key={o.id} value={o.id}>{o.title || '未命名作品'} · {o.contentFormLabel}</option>
                  ))}
                </select>
              </label>
              <label className="field">
                正文块
                <select className="input" value={blockId} onChange={(e) => setBlockId(e.target.value)}
                  aria-label="选择正文块" disabled={blocks.length === 0}>
                  {blocks.length === 0 && <option value="">暂无正文块</option>}
                  {blocks.map((b, index) => (
                    <option key={b.id} value={b.id}>
                      {index + 1}. {b.title || '未命名块'}（{b.content.length} 字）
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
        {notice && <p className="small" role="status">{notice}</p>}
      </div>

      {selectedBlock && selectedOutput && (
        <ExtractionPanel
          projectId={projectId}
          chapterId={selectedBlock.id}
          chapterTitle={`${selectedOutput.title || '未命名作品'} · ${selectedBlock.title || '未命名块'}`}
          chapterBody={selectedBlock.content}
          source={{ outputId: selectedOutput.id, blockId: selectedBlock.id }}
        />
      )}
    </div>
  );
}
