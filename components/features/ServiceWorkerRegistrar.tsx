'use client';

import { useEffect } from 'react';

/**
 * 在客户端注册 Service Worker。服务端 layout 只渲染本组件，不直接调用 navigator。
 * 线上安装能力是否生效，用 verify_homescreen.py 复核，不靠本组件返回值判断。
 */
export function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    void navigator.serviceWorker.register('/sw.js').catch(() => {
      // 注册失败不影响页面主流程；上线后由体检脚本给出明确结论。
    });
  }, []);
  return null;
}
