'use client';

import { useState } from 'react';

/**
 * 指标文件导入（DEBT-010）：CSV/JSON 前端先验扩展名 + MIME + 大小，
 * 服务端再验一次（文本层 NUL / 字节上限），双保险。原 WorkDetailPanel 拆出，避免文件膨胀。
 */
export function MetricsImport({
  workId,
  onDone,
  onNotice,
}: {
  workId: string;
  onDone: () => Promise<void>;
  onNotice: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);

  async function importFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    onNotice('');
    const name = file.name.toLowerCase();
    const okExt = name.endsWith('.csv') || name.endsWith('.json');
    const okMime = file.type === '' || file.type === 'text/csv' || file.type === 'application/json' || file.type === 'text/plain';
    if (!okExt || !okMime) {
      onNotice('只支持纯文本 .csv / .json 文件');
      return;
    }
    if (file.size > 2_000_000) {
      onNotice('文件超过 2 MB，请拆分后再导入');
      return;
    }
    setBusy(true);
    try {
      const text = await file.text();
      if (text.includes('\u0000')) {
        onNotice('文件含二进制字符，请只导入纯文本');
        return;
      }
      const format = name.endsWith('.json') ? 'json' : 'csv';
      const res = await fetch(`/api/works/${workId}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'import', format, text }),
      });
      const data = (await res.json()) as { imported?: number; error?: string };
      if (!res.ok) {
        onNotice(data.error ?? '导入失败');
        return;
      }
      await onDone();
      onNotice(`已导入 ${data.imported ?? 0} 条真实指标，来源标记为「文件导入」。`);
    } catch {
      onNotice('读取文件失败，请重试');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <label className="btn btn-quiet" style={{ display: 'inline-flex', marginTop: 10, cursor: 'pointer' }}>
        {busy ? '导入中…' : '从 CSV / JSON 导入'}
        <input
          type="file"
          accept=".csv,.json,text/csv,application/json"
          onChange={importFile}
          disabled={busy}
          style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }}
          aria-label="选择指标文件"
        />
      </label>
      <p className="tiny muted" style={{ marginTop: 6 }}>
        CSV 首行需含 platform,metric,value；JSON 用数组或 {'{ metrics: [...] }'}。导入的指标一律标「文件导入」。
      </p>
    </>
  );
}
