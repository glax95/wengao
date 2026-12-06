/**
 * 把时间戳或 Date 转换为「2026年10月30日」格式。
 * 纯函数：相同输入必得相同输出，不读取当前时间。
 */
export function formatChineseDate(input: number | Date): string {
  const date = input instanceof Date ? input : new Date(input);
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const day = date.getDate();
  return `${year}年${month}月${day}日`;
}

/** 「3 天前」这种相对时间，工作台列表用；纯函数，传入 now 便于测试。 */
export function formatRelative(input: number | Date, now: Date = new Date()): string {
  const date = input instanceof Date ? input : new Date(input);
  const diff = now.getTime() - date.getTime();
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;

  if (diff < minute) return '刚刚';
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 30 * day) return `${Math.floor(diff / day)} 天前`;
  return formatChineseDate(date);
}

/** 千字以上折成「1.2 万字」，列表里不摆一串数字。 */
export function formatHanCount(count: number): string {
  if (count < 1000) return `${count} 字`;
  const wan = count / 10000;
  if (wan < 1) return `${(count / 1000).toFixed(1)} 千字`;
  return `${wan.toFixed(1)} 万字`;
}

