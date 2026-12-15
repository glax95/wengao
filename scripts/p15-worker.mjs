/**
 * 正式后台 Worker 进程（P16 唯一运行方式）。
 * 与 Web 服务分开部署/常驻；多实例同时启动由 p157_worker_leases 行租约选出单主。
 */
import { register } from 'node:module';
register('./ts-test-loader.mjs', import.meta.url);

const { startP157Worker } = await import('../lib/p157/worker.ts');
startP157Worker();
