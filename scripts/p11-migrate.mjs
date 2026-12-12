/**
 * P11 自包含迁移助手：只应用 0014–0017 中实际存在的追加迁移。
 * 不跑全量 migrate，不触碰 0001–0013，不改历史 checksum；逐版本事务。
 * 0014_p11_core、0015_p11_rules_tools 与 0016_p11_knowledge_closure 已就位；
 * 0017 文件未出现时跳过，避免提前创建后续阶段的表。0014/0015 checksum 不变。
 */
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const VERSIONS = [
  '0014_p11_core',
  '0015_p11_rules_tools',
  '0016_p11_knowledge_closure',
  '0017_p11_evaluation',
];
const checksumOf = (text) => createHash('sha256').update(text).digest('hex');

/** 供回归脚本 import：接受已连接的 pg.Client，应用当前存在的 P11 追加迁移。 */
export async function applyP11Migrations(client) {
  await client.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`,
  );
  const applied = [];
  for (const version of VERSIONS) {
    const file = path.resolve(process.cwd(), `db/migrations/${version}.sql`);
    let sql;
    try {
      sql = await readFile(file, 'utf8');
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') continue;
      throw error;
    }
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
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
    applied.push(version);
  }
  return applied;
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL 未配置');
    process.exit(1);
  }
  const pg = (await import('pg')).default;
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const applied = await applyP11Migrations(client);
    console.log(`[p11-migrate] ${applied.length > 0 ? applied.join(', ') : '0014 已就位'}：P11 迁移完成`);
  } finally {
    await client.end();
  }
}
