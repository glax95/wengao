'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';

/**
 * UX-7.1 首轮自动触发（不渲染 UI）。
 *
 * 状态真源在服务端 project_first_runs，这里只做两件事：
 * - pending：调用一次幂等路由，服务端 CAS 抢占 processing 并完成回应；
 * - processing（别的标签正在跑）：轮询服务端状态，等终态后刷新页面。
 *
 * 重复挂载、多标签、刷新都由服务端 CAS + dedupeKey 兜底；本组件的 ref 只减少
 * 同一次挂载内的无谓重复请求，不承担幂等责任。completed/failed/none 不自动触发：
 * failed 由工作台的重试入口显式 retry:true，老项目不补造首轮。
 */
type FirstRunStatus = 'none' | 'pending' | 'processing' | 'completed' | 'failed';

export function FirstRunStarter({
  projectId,
  status,
}: {
  projectId: string;
  status: FirstRunStatus;
}) {
  const router = useRouter();
  const startedRef = useRef(false);

  useEffect(() => {
    if (status !== 'pending' || startedRef.current) return;
    startedRef.current = true;
    let cancelled = false;
    const url = `/api/projects/${projectId}/first-response`;
    void (async () => {
      try {
        await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
        });
      } catch {
        // 网络中断：服务端仍停在 pending/processing，重进或刷新会再次触发同一幂等流程。
      } finally {
        if (!cancelled) router.refresh();
      }
    })();
    return () => { cancelled = true; };
  }, [projectId, status, router]);

  useEffect(() => {
    if (status !== 'processing') return;
    let cancelled = false;
    const url = `/api/projects/${projectId}/first-response`;
    const timer = setInterval(() => {
      void (async () => {
        try {
          const res = await fetch(url, { cache: 'no-store' });
          const data = (await res.json()) as { status?: FirstRunStatus };
          if (!cancelled && data.status !== 'pending' && data.status !== 'processing') {
            router.refresh();
          }
        } catch {
          // 轮询失败不打断，下一个间隔继续。
        }
      })();
    }, 1500);
    return () => { cancelled = true; clearInterval(timer); };
  }, [projectId, status, router]);

  return null;
}
