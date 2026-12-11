/**
 * UX-2 自然语言开场：从作者第一句话派生一个可改的工作名。
 * 纯函数，原话留在对话里不摘要；这里只生成显示名，去常见开头词、截到 24 字。
 * 抽成独立文件是为了让回归脚本能真调同一份逻辑，不在 Server Action 里藏不可测的分支。
 */
export function titleFromOpening(opening: string): string {
  const cleaned = opening
    .trim()
    .replace(/^(我想写写|我想写一篇|我想写写那次|我想写|我想聊聊|我有一段|我有一个|关于|帮我写|写一篇|写一本)\s*/u, '')
    .trim();
  if (!cleaned) return '未命名稿子';
  const flat = cleaned.replace(/\s+/gu, ' ');
  return flat.length > 24 ? `${flat.slice(0, 24)}…` : flat;
}
