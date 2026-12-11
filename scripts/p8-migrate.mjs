/**
 * P8 自包含迁移助手：只应用 0006_p8_quota 与 0007_p8_tasks 两份纯追加迁移。
 * 不跑全量 migrate，避免与本地历史 0004_p7 checksum drift 无关的问题阻塞 P8 回归。
 * 已应用且 checksum 一致则跳过；不一致立即停止，不放宽校验、不改历史迁移。
 */
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const VERSIONS = ['0006_p8_quota', '0007_p8_tasks', '0008_p8_lifecycle'];
const checksumOf = (text) => createHash('sha256').update(text).digest('hex');

/** 供测试脚本 import：接受一个已连接的 pg.Client，应用 P8 追加迁移。 */
export async function applyP8Migrations(client) {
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
    await applyP8Migrations(client);
    console.log('[p8-migrate] 0006/0007/0008 已就位');
  } finally {
    await client.end();
  }
}
