import 'server-only';
import { neon } from '@neondatabase/serverless';
import { drizzle as drizzleHttp } from 'drizzle-orm/neon-http';
import { drizzle as drizzleNode, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';

/**
 * 数据库连接。
 *
 * 生产：Neon Serverless PostgreSQL，走 HTTP 驱动（连接串含 neon.tech 时自动识别）。
 * 本地：`npm run db:dev` 起一个真实 Postgres，走 TCP 驱动，SQL 行为与线上一致。
 *
 * 两种驱动的查询构造器 API 相同，因此对外只暴露一个 `Database` 类型。
 * 这里用一次显式断言把两种实现的差异收在文件内部——不写 any，也不写 @ts-ignore。
 */

export type Database = NodePgDatabase<typeof schema>;

type DbGlobal = typeof globalThis & {
  __wengaoDb?: Database;
  __wengaoPool?: Pool;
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
    const http = drizzleHttp(neon(url), { schema });
    return http as unknown as Database;
  }

  if (!globalForDb.__wengaoPool) {
    globalForDb.__wengaoPool = new Pool({ connectionString: url, max: 8 });
  }
  return drizzleNode(globalForDb.__wengaoPool, { schema }) as Database;
}

export const db: Database = globalForDb.__wengaoDb ?? createDb();

if (process.env.NODE_ENV !== 'production') {
  globalForDb.__wengaoDb = db;
}
