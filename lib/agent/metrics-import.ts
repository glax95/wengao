/**
 * 作品指标文件导入（DEBT-010）。
 * 纯函数：把用户上传的 CSV / JSON 文本解析成待补录指标，不碰仓储、不调模型。
 * 数据纪律：解析结果一律标 source=file，AI 不能经此路径冒充真实平台数据。
 */

export type ImportedMetric = {
  platform: string;
  metric: string;
  value: string;
  source: 'file';
};

export type ParseResult = { metrics: ImportedMetric[]; error: string | null };

function clean(v: unknown): string {
  return typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
}

/** 解析 CSV：首行表头需含 platform/metric/value（也接受中文列名），按逗号分列，支持引号。 */
function parseCsv(text: string): ImportedMetric[] {
  const rows: string[][] = [];
  let field = '';
  let row: string[] = [];
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else {
        quoted = !quoted;
      }
    } else if (ch === ',' && !quoted) {
      row.push(field);
      field = '';
    } else if ((ch === '\n' || ch === '\r') && !quoted) {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field);
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((c) => c.trim())) rows.push(row);
  if (rows.length < 2) return [];

  const header = (rows.at(0) ?? []).map((h) => h.trim().toLowerCase());
  const col = (names: string[]) => {
    for (const name of names) {
      const idx = header.indexOf(name);
      if (idx >= 0) return idx;
    }
    return -1;
  };
  const p = col(['platform', '平台']);
  const m = col(['metric', '指标']);
  const v = col(['value', '值']);
  if (p < 0 || m < 0 || v < 0) return [];

  return rows.slice(1).flatMap((cells) => {
    const platform = clean(cells.at(p));
    const metric = clean(cells.at(m));
    const value = clean(cells.at(v));
    if (!platform || !metric || !value) return [];
    return [{ platform: platform.slice(0, 60), metric: metric.slice(0, 60), value: value.slice(0, 120), source: 'file' as const }];
  });
}

/** 解析 JSON：顶层数组，或 { metrics: [...] }；每项三字段。 */
function parseJson(text: string): ImportedMetric[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const list = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray((data as { metrics?: unknown }).metrics)
      ? (data as { metrics: unknown[] }).metrics
      : [];
  return list.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const rec = item as Record<string, unknown>;
    const platform = clean(rec.platform ?? rec['平台']);
    const metric = clean(rec.metric ?? rec['指标']);
    const value = clean(rec.value ?? rec['值']);
    if (!platform || !metric || !value) return [];
    return [{ platform: platform.slice(0, 60), metric: metric.slice(0, 60), value: value.slice(0, 120), source: 'file' as const }];
  });
}

/** 统一入口：按格式选解析器；空结果给出明确错误，不静默当成成功导入。 */
export function parseMetricsFile(format: 'csv' | 'json', text: string): ParseResult {
  if (typeof text !== 'string' || !text.trim()) {
    return { metrics: [], error: '文件内容为空' };
  }
  if (text.length > 200_000) {
    return { metrics: [], error: '文件超过 20 万字，请拆分后再导入' };
  }
  if (/\u0000/.test(text)) {
    return { metrics: [], error: '文件含二进制字符，请只导入纯文本 CSV/JSON' };
  }
  const metrics = format === 'json' ? parseJson(text) : parseCsv(text);
  if (metrics.length === 0) {
    return {
      metrics: [],
      error: format === 'json'
        ? '没有解析出有效指标：需要数组或 { metrics: [...] }，每项含 platform/metric/value'
        : '没有解析出有效指标：首行需含 platform,metric,value 三列',
    };
  }
  return { metrics, error: null };
}
