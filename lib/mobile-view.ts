/**
 * UX-6 移动端主视图纯函数（不连库、不调模型）。
 *
 * 移动端不是桌面三栏的纵向堆叠，而是三个可切换主视图：
 * chat（对话/当前任务，默认）/ outline（大纲/章节）/ ideas（思想/素材）。
 * 桌面（>900px）仍保持三栏，视图状态只影响移动端 CSS 显隐。
 */

export const MOBILE_VIEWS = ['chat', 'outline', 'ideas'] as const;
export type MobileView = (typeof MOBILE_VIEWS)[number];

export const MOBILE_VIEW_LABELS: Record<MobileView, { label: string; hint: string }> = {
  chat: { label: '对话', hint: '当前任务' },
  // UX-7.5 §9.3：这个视图实际呈现的是章节导航 + 辅助工具，不是真正的大纲结构，
  // 按需求改名为「章节」，避免名称与内容不符。内部 key 保持 outline 不动路由/CSS。
  outline: { label: '章节', hint: '导航' },
  ideas: { label: '思想', hint: '素材' },
};

export const DEFAULT_MOBILE_VIEW: MobileView = 'chat';

/** 标签与断言共用，未知值回落到默认视图而不是崩溃。 */
export function mobileViewLabel(view: string): string {
  return MOBILE_VIEW_LABELS[view as MobileView]?.label ?? MOBILE_VIEW_LABELS[DEFAULT_MOBILE_VIEW].label;
}

export function isMobileView(view: string): view is MobileView {
  return (MOBILE_VIEWS as readonly string[]).includes(view);
}

/** 编辑器移动端抽屉：默认 none，章节 / 朱批二选一，进入专注时关闭。 */
export const EDITOR_ASIDES = ['chapters', 'coaching'] as const;
export type EditorAside = (typeof EDITOR_ASIDES)[number] | 'none';
