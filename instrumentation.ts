/**
 * P16 §2.6：Worker 运行方式与 Web 服务解耦。
 *
 * instrumentation 同时会进入 Edge 运行时，不能在这里导入依赖 pg/Node 内置模块的 Worker。
 * 唯一正式运行方式是独立进程 `npm run worker:p15`（见 docs/P16-WORKER-RUNTIME.md），
 * 由部署平台在 Web 服务之外常驻启动；页面/API 访问不会启动或停止后台任务。
 */
export async function register(): Promise<void> {
  // 无副作用：仅保留 Next.js 项目约定入口。
}
