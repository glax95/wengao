import 'server-only';
import { Pool as NeonPool } from '@neondatabase/serverless';
import { drizzle as drizzleNeonServerless } from 'drizzle-orm/neon-serverless';
import { drizzle as drizzleNode, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';

/**
 * 数据库连接。
 *
 * 生产：Neon Serverless PostgreSQL，走 neon-serverless Pool（WebSocket），**支持事务**。
 *   不能用 neon-http：该驱动不支持 db.transaction()，而项目有 4 处事务
 *   （ablation apply/restore、conversation 快照、writing 大纲确认），生产会全部抛错。
 *   本地 pg 驱动支持事务，所以只用本地回归会假绿——这里必须从驱动层对齐。
 * 本地：`npm run db:dev` 起一个真实 Postgres，走 TCP 驱动，SQL 行为与线上一致。
 *
 * 两种驱动的查询构造器 API 相同，因此对外只暴露一个 `Database` 类型。
 * 这里用一次显式断言把两种实现的差异收在文件内部——不写 any，也不写 @ts-ignore。
 */

export type Database = NodePgDatabase<typeof schema>;

type DbGlobal = typeof globalThis & {
  __wengaoDb?: Database;
  __wengaoPool?: Pool;
  __wengaoNeonPool?: NeonPool;
};

const globalForDb = globalThis as DbGlobal;

function isNeonUrl(url: string): boolean {
  return /neon\.tech|neon\.build/.test(url);
}

function createDb(): Database {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      'DATABASE_URL 未配置：本地开发先跑 `npm run db:dev`，生产填 Neon 连接串到 .env.local',
    );
  }

  if (isNeonUrl(url)) {
    // neon-serverless Pool 走 WebSocket，支持事务；必须缓存复用，
    // 不能每次 drizzleNeonServerless(url) 新建（其 driver 内部每次 new Pool）。
    if (!globalForDb.__wengaoNeonPool) {
      const pool = new NeonPool({ connectionString: url });
      // 空闲连接上的异步错误不抛出会拖垮进程，挂监听留痕。
      pool.on('error', (err) => console.error('[db] Neon pool 连接错误', err));
      globalForDb.__wengaoNeonPool = pool;
    }
    return drizzleNeonServerless(globalForDb.__wengaoNeonPool, { schema }) as unknown as Database;
  }

  if (!globalForDb.__wengaoPool) {
    globalForDb.__wengaoPool = new Pool({ connectionString: url, max: 8 });
  }
  return drizzleNode(globalForDb.__wengaoPool, { schema }) as Database;
}

export const db: Database = globalForDb.__wengaoDb ?? createDb();

// 生产也要缓存 db 实例：Serverless 下每个模块加载新建连接会连接爆炸。
globalForDb.__wengaoDb = db;
