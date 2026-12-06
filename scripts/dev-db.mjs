/**
 * 本地开发数据库：起一个真实 Postgres（不是 SQLite，不是内存 mock）。
 *
 * 用途只有一个——让本机在没有 Neon 连接串时也能跑通全链路。
 * 数据落在 ./.pgdata（已被 .gitignore 忽略），首次运行会初始化。
 *
 * 账号密码只来自环境变量（PG_DEV_USER / PG_DEV_PASSWORD），脚本里不留凭据；
 * 默认值仅用于本机 127.0.0.1 的开发实例，不对应任何线上环境。
 *
 * 用法：
 *   npm run db:dev        # 前台运行，Ctrl+C 退出
 *   npm run db:migrate    # 另一个终端建表
 */
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';
import path from 'node:path';

const DATA_DIR = path.resolve(process.cwd(), '.pgdata');
const PORT = Number(process.env.PG_DEV_PORT ?? 55432);
const DB_NAME = process.env.PG_DEV_DB ?? 'wengao';
const USER = process.env.PG_DEV_USER ?? 'devuser';
const PASSWORD = process.env.PG_DEV_PASSWORD ?? 'devuser';

const pg = new EmbeddedPostgres({
  databaseDir: DATA_DIR,
  user: USER,
  password: PASSWORD,
  port: PORT,
  persistent: true,
  // 中文书稿必须 UTF8；不指定时 initdb 会按 C locale 建成 SQL_ASCII
  initdbFlags: ['--encoding=UTF8', '--locale=C'],
});

const fresh = !existsSync(DATA_DIR);

if (fresh) {
  console.log('[db:dev] 首次初始化数据目录 …');
  await pg.initialise();
}

await pg.start();

try {
  await pg.createDatabase(DB_NAME);
} catch {
  // 库已存在，忽略
}

console.log('');
console.log(`[db:dev] Postgres 已启动：127.0.0.1:${PORT}/${DB_NAME}（账号 ${USER}）`);
console.log('[db:dev] 把连接串写进 .env.local 的 DATABASE_URL；凭据取 PG_DEV_USER / PG_DEV_PASSWORD');
console.log('[db:dev] 另开终端跑 `npm run db:migrate` 建表；Ctrl+C 退出');
console.log('');

const shutdown = async () => {
  console.log('\n[db:dev] 正在停止 …');
  await pg.stop();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// 保持进程存活
await new Promise(() => {});
