/**
 * Next.js 启动钩子刻意不在这里导入 Worker。
 *
 * instrumentation 同时会进入 Edge 运行时，而 Worker 依赖 pg/Node 内置模块；
 * 在那里动态导入会让 pg 被错打进 Edge bundle。Worker 改由 Node 运行时的
 * POST /api/p15/review、POST /api/p157/discover 和深挖操作懒启动，
 * 独立进程模式仍可用 `npm run worker:p15`。
 */
export async function register(): Promise<void> {
  // 无副作用：保持文件存在仅为项目约定，真实启动点见上述 Node API。
}
