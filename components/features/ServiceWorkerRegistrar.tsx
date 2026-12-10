'use client';

import { useEffect } from 'react';

/**
 * 在客户端注册 Service Worker。服务端 layout 只渲染本组件，不直接调用 navigator。
 * 线上安装能力是否生效，用 verify_homescreen.py 复核，不靠本组件返回值判断。
 */
export function ServiceWorkerRegistrar() {
  useEffect(() => {
    // 开发态 HMR / 重启会替换 chunk URL 与内容，SW 旧缓存会让首屏脚本错配并抛客户端异常。
    // PWA 安装能力只在生产构建验证；线上用 verify_homescreen.py 复核。
    if (process.env.NODE_ENV !== 'production') return;
    if (!('serviceWorker' in navigator)) return;
    void navigator.serviceWorker.register('/sw.js').catch(() => {
      // 注册失败不影响页面主流程；上线后由体检脚本给出明确结论。
    });
  }, []);
  return null;
}
