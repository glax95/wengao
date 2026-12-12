/**
 * P13 日期/时区纯函数：本地日期按 IANA 时区计算，历史 local_date 一经写入不随设置变化。
 * 关键纪律：绝不用 toISOString().slice(0,10)（那是 UTC 日期，跨时区会错）。
 */

/** 记录类型枚举：可选轻量元数据，空串表示未分类（需求 §2.3）。 */
export const ENTRY_TYPES = ['idea', 'question', 'experience', 'observation', 'learning', 'writing_progress', 'other'] as const;
export type EntryType = (typeof ENTRY_TYPES)[number];

export const ENTRY_TYPE_LABELS: Record<EntryType, string> = {
  idea: '想法', question: '问题', experience: '经历', observation: '观察',
  learning: '学习/阅读', writing_progress: '写作进展', other: '其他',
};

/** 校验 IANA 时区标识；非法时抛错，不静默回退到 UTC。 */
export function assertIanaTimezone(timezone: string): string {
  if (!timezone || typeof timezone !== 'string') throw new Error('缺少时区标识');
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: timezone });
    return timezone;
  } catch {
    throw new Error(`无效的时区标识：${timezone}`);
  }
}

/** 从浏览器 Intl 得到的时区；不可用回退 Asia/Shanghai，明确记录来源。 */
export function browserTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz ? assertIanaTimezone(tz) : 'Asia/Shanghai';
  } catch {
    return 'Asia/Shanghai';
  }
}

/** 按指定时区把时刻格式化为本地自然日 YYYY-MM-DD。 */
export function localDateOf(instant: Date, timezone: string): string {
  const tz = assertIanaTimezone(timezone);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(instant);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** 今天的本地日期（服务器时刻按 owner 时区）。 */
export function todayInTimezone(timezone: string, now: Date = new Date()): string {
  return localDateOf(now, timezone);
}

/** 校验 YYYY-MM-DD 且是真实存在的日期（拒绝 2026-02-30）。 */
export function isValidLocalDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (y === undefined || m === undefined || d === undefined) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** 解析保存请求里的目标记录日期：补录时指定 local_date，否则按 owner 时区取今天。 */
export function resolveLocalDate(input: unknown, timezone: string, now: Date = new Date()): { date: string; backfilled: boolean } {
  if (input === undefined || input === null || input === '') {
    return { date: todayInTimezone(timezone, now), backfilled: false };
  }
  if (typeof input !== 'string' || !isValidLocalDate(input)) {
    throw new Error('记录日期格式不合法（应为 YYYY-MM-DD）');
  }
  const today = todayInTimezone(timezone, now);
  return { date: input, backfilled: input !== today };
}

/** 计算某周（周一为起点）的起止日期，供周回顾覆盖日期范围。 */
export function weekBounds(localDate: string): { weekStart: string; weekEnd: string } {
  if (!isValidLocalDate(localDate)) throw new Error('本地日期不合法');
  const [y, m, d] = localDate.split('-').map(Number);
  const day = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
  const weekday = day.getUTCDay(); // 0=周日
  const back = weekday === 0 ? 6 : weekday - 1;
  const start = new Date(day.getTime() - back * 86400000);
  const end = new Date(start.getTime() + 6 * 86400000);
  const fmt = (dt: Date) => dt.toISOString().slice(0, 10);
  return { weekStart: fmt(start), weekEnd: fmt(end) };
}

/** 最近 N 天的本地日期序列（含今天），用于记录节奏分布。 */
export function recentLocalDates(days: number, timezone: string, now: Date = new Date()): string[] {
  const today = localDateOf(now, timezone);
  const [y, m, d] = today.split('-').map(Number);
  const base = Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1);
  return Array.from({ length: Math.max(1, Math.min(365, days)) }, (_, i) =>
    new Date(base - (days - 1 - i) * 86400000).toISOString().slice(0, 10));
}
