/**
 * UX-4 草稿采纳：把 AI 草稿追加到作者正文末尾。
 * 纯函数，抽出来是为了让回归能真调「非覆盖」这条纪律，不靠组件截图判断。
 * 原文一个字符都不改；已有正文与新草稿之间空一行。
 */
export function appendDraftToBody(currentBody: string, draftContent: string): string {
  const draft = draftContent.trim();
  if (!draft) return currentBody;
  return currentBody.trim() ? `${currentBody.trimEnd()}\n\n${draft}` : draft;
}
