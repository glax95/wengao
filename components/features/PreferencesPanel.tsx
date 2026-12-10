'use client';

import { useEffect, useState } from 'react';
import {
  FONT_LABEL,
  FONT_SCALE,
  FONT_SIZES,
  STORAGE_FONT,
  STORAGE_THEME,
  THEMES,
  isFontSize,
  isTheme,
  writeStored,
  type FontSize,
  type Theme,
} from '@/lib/preferences';

/** 设置页展示偏好：切换时同时写 localStorage 与 <html>，立即生效，刷新后保留。 */
export function PreferencesPanel() {
  const [theme, setTheme] = useState<Theme>('dark');
  const [fontSize, setFontSize] = useState<FontSize>('standard');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    const storedTheme = root.getAttribute('data-theme');
    const storedFont = root.getAttribute('data-font');
    if (isTheme(storedTheme)) setTheme(storedTheme);
    if (isFontSize(storedFont)) setFontSize(storedFont);
    setReady(true);
  }, []);

  function chooseTheme(next: Theme) {
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    writeStored(localStorage, STORAGE_THEME, next);
  }

  function chooseFont(next: FontSize) {
    setFontSize(next);
    document.documentElement.style.setProperty('--font-scale', String(FONT_SCALE[next]));
    document.documentElement.setAttribute('data-font', next);
    writeStored(localStorage, STORAGE_FONT, next);
  }

  return (
    <section className="inst-section" aria-labelledby="pref-title">
      <div className="inst-section-head">
        <span className="inst-k">SECTION 01 / DISPLAY</span>
        <h2 id="pref-title">外观与可读性</h2>
        <p>两套主题同一组读数；字号调节会真正改变正文和控件大小，关闭双指缩放后用它放大阅读。</p>
      </div>

      <div className="pref-row">
        <div className="pref-label">
          <strong>主题</strong>
          <span className="tiny muted">黑天=深青黑仪器屏，白天=白底近黑字</span>
        </div>
        <div className="pref-options" role="group" aria-label="主题">
          {THEMES.map((t) => (
            <button
              key={t}
              type="button"
              className="btn btn-quiet"
              data-active={ready && theme === t}
              aria-pressed={ready && theme === t}
              onClick={() => chooseTheme(t)}
            >
              {t === 'dark' ? '黑天' : '白天'}
            </button>
          ))}
        </div>
      </div>

      <div className="pref-row">
        <div className="pref-label">
          <strong>字号</strong>
          <span className="tiny muted">作用于正文、输入框与按钮，刷新后保留</span>
        </div>
        <div className="pref-options" role="group" aria-label="字号">
          {FONT_SIZES.map((f) => (
            <button
              key={f}
              type="button"
              className="btn btn-quiet"
              data-active={ready && fontSize === f}
              aria-pressed={ready && fontSize === f}
              onClick={() => chooseFont(f)}
            >
              {FONT_LABEL[f]}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
