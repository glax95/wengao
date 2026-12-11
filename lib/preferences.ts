/**
 * 展示偏好（P4 建立；UI/UX 2.0 UX-1 更新注释）。
 *
 * 纯函数 + localStorage，不落数据库、不绑定账号：匿名会话下偏好随浏览器保存。
 * - theme：light | dark，默认跟随 prefers-color-scheme，用户手动切换后覆盖
 *   （Q15 后默认主题为暖色编辑部 Light；深色保留但非浅色反色照搬）
 * - fontSize：三档，作用于根字号，真正影响正文与控件高度。
 *   Q17（2026-12-12）已恢复浏览器正常缩放，字号三档作为缩放之外的辅助放大入口。
 * 服务端不读这些值；首屏由内联脚本在 hydration 前写入 <html>，避免闪烁。
 */

export const THEMES = ['light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

export const FONT_SIZES = ['small', 'standard', 'large'] as const;
export type FontSize = (typeof FONT_SIZES)[number];

export const STORAGE_THEME = 'wg-theme';
export const STORAGE_FONT = 'wg-font-size';

/** 根字号乘数：浏览器缩放之外的辅助放大，小/标准/大三档。 */
export const FONT_SCALE: Record<FontSize, number> = {
  small: 0.9,
  standard: 1,
  large: 1.15,
};

export const FONT_LABEL: Record<FontSize, string> = {
  small: '小',
  standard: '标准',
  large: '大',
};

export function isTheme(v: unknown): v is Theme {
  return typeof v === 'string' && (THEMES as readonly string[]).includes(v);
}

/** 类型守卫：判断存储值是否为合法字号档位。 */
export function isFontSize(v: unknown): v is FontSize {
  return typeof v === 'string' && (FONT_SIZES as readonly string[]).includes(v);
}

/** 读偏好；无存储值或值为无效字符串时返回 null，交由调用方取系统默认。 */
export function readStored(storage: Pick<Storage, 'getItem'> | null, key: string): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

/** 写偏好；隐私模式下 localStorage 抛错时静默失败，不影响功能。 */
export function writeStored(
  storage: Pick<Storage, 'setItem'> | null,
  key: string,
  value: string,
): void {
  if (!storage) return;
  try {
    storage.setItem(key, value);
  } catch {
    /* 存储不可用：偏好仅本次会话有效 */
  }
}

/**
 * 首屏内核验脚本文本。放在 <head> 里、hydration 前同步执行，避免主题闪烁。
 * 只读 localStorage 与系统偏好，写 documentElement 的 data 属性；不含任何外链或网络请求。
 */
export const PREFERENCE_BOOTSTRAP = `(function(){try{var r=document.documentElement;var t=localStorage.getItem('${STORAGE_THEME}');if(t!=='light'&&t!=='dark')t=window.matchMedia('(prefers-color-scheme: light)').matches?'light':'dark';r.setAttribute('data-theme',t);var f=localStorage.getItem('${STORAGE_FONT}');if(f!=='small'&&f!=='standard'&&f!=='large')f='standard';var s=f==='small'?${FONT_SCALE.small}:f==='large'?${FONT_SCALE.large}:${FONT_SCALE.standard};r.style.setProperty('--font-scale',String(s));r.setAttribute('data-font',f);}catch(e){}})();`;
