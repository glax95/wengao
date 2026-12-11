/**
 * UX-7.3 编辑器保存状态机（纯函数，无 React 依赖，可独立测试）。
 *
 * 四态互斥：saved / dirty / saving / error。
 * - 任何正文编辑立即使旧的 saved 失效 → dirty；
 * - 开始保存（自动或 Ctrl+S，走同一入口）→ saving；
 * - 只有服务端确认成功才 → saved 并更新时间；
 * - 明确失败或结果无法确认（网络/超时）→ error，绝不假装成功。
 */
export type SaveState = 'saved' | 'dirty' | 'saving' | 'error';

export type SaveEvent =
  | { type: 'edit' }
  | { type: 'save-start' }
  | { type: 'save-ok'; at: string }
  | { type: 'save-fail'; reason: string };

export type SaveView = {
  state: SaveState;
  savedAt: string;
  error: string;
};

export const INITIAL_SAVE_VIEW: SaveView = { state: 'dirty', savedAt: '', error: '' };

/** 用编辑/保存/成功/失败四类事件推进保存状态；失败保留 dirty，不冒充已保存。 */
export function reduceSave(view: SaveView, event: SaveEvent): SaveView {
  switch (event.type) {
    case 'edit':
      // 编辑不覆盖 saving 中已发出的请求：内容变了会触发下一轮自动保存，
      // 但当前请求的返回不能把新内容误标为 saved。调用方用版本号丢弃过期回执。
      return { ...view, state: 'dirty', error: '' };
    case 'save-start':
      return { ...view, state: 'saving', error: '' };
    case 'save-ok':
      return { state: 'saved', savedAt: event.at, error: '' };
    case 'save-fail':
      return { ...view, state: 'error', error: event.reason };
  }
}

/** 是否需要在离开页面时提醒：未保存或失败或正在保存。 */
export function needsLeaveWarning(state: SaveState): boolean {
  return state === 'dirty' || state === 'saving' || state === 'error';
}

/** 轻量状态文案，不遮挡编辑器。 */
export function saveLabel(view: SaveView): string {
  switch (view.state) {
    case 'saved': return view.savedAt ? `已保存 ${view.savedAt}` : '已保存';
    case 'dirty': return '有未保存修改';
    case 'saving': return '正在保存…';
    case 'error': return `保存失败 · 重试${view.error ? `（${view.error}）` : ''}`;
  }
}
