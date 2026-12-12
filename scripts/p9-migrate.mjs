/**
 * P9 自包含迁移助手：只应用 P9 自己的追加迁移（0009_p9_coach ~ 0012_p9_cost）。
 * 不跑全量 migrate，绝不触碰 0001-0008，也绝不修改已存在迁移记录行的 checksum。
 * 已应用且 checksum 一致则跳过；不一致立即停止。
 */
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const VERSIONS = ['0009_p9_coach', '0010_p9_search', '0011_p9_review', '0012_p9_cost'];
const checksumOf = (text) => createHash('sha256').update(text).digest('hex');

/** 供测试脚本 import：接受一个已连接的 pg.Client，应用 P9 追加迁移。 */
export async function applyP9Migrations(client) {
  await client.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`,
  );
  for (const version of VERSIONS) {
    const sql = await readFile(path.resolve(process.cwd(), `db/migrations/${version}.sql`), 'utf8');
    const checksum = checksumOf(sql);
    const { rows } = await client.query('SELECT checksum FROM schema_migrations WHERE version = $1', [version]);
    if (rows.length > 0) {
      if (rows[0].checksum !== checksum) {
        throw new Error(`迁移 ${version} 的 checksum 与已应用记录不一致：可能被篡改或修改，已停止`);
      }
      continue;
    }
    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [version, checksum]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
  }
}

// 直接运行时单独应用一次。
if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const url = process.env.DATABASE_URL;
  if (!url) { console.error('DATABASE_URL 未配置'); process.exit(1); }
  const pg = (await import('pg')).default;
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await applyP9Migrations(client);
    console.log('[p9-migrate] 0009/0010/0011/0012 已就位');
  } finally {
    await client.end();
  }
}
