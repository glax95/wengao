/** 独立 P15 Worker 进程：与 Next.js 内嵌 Worker 二选一，不要同时启动多个实例。 */
import { register } from 'node:module';
register('./ts-test-loader.mjs', import.meta.url);

const { startP157Worker } = await import('../lib/p157/worker.ts');
startP157Worker();
