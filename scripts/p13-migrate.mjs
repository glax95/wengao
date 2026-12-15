/**
 * P13 自包含迁移助手：只应用 0023+ 中实际存在的追加迁移，不改 0001–0022 checksum。
 * 供回归脚本 import 与命令行直接调用两种用法。
 */
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const VERSIONS = ["0023_p13_daily", "0024_p13_reminders", "0025_p13_8_reliability", "0026_p13_8_relation_semantic", "0027_p14_message_intents", "0028_p14_interview_sessions", "0029_p14_material_candidates", "0030_p14_turn_results", "0031_p15_insights", "0032_p15_evolution_growth", "0033_p157_closure", "0034_p16_interview_context", "0035_p16_worker_lease", "0036_p16_topic_scope"];
const checksumOf = (text) => createHash('sha256').update(text).digest('hex');

/** 接受已连接的 pg.Client，逐版本事务应用当前存在的 P13 追加迁移。 */
export async function applyP13Migrations(client) {
  await client.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`,
  );
  const applied = [];
  for (const version of VERSIONS) {
    let sql;
    try {
      sql = await readFile(path.resolve(process.cwd(), `db/migrations/${version}.sql`), 'utf8');
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') continue;
      throw error;
    }
    const checksum = checksumOf(sql);
    const { rows } = await client.query('SELECT checksum FROM schema_migrations WHERE version = $1', [version]);
    if (rows.length > 0) {
      if (rows[0].checksum !== checksum) throw new Error(`迁移 ${version} checksum 不一致，已停止`);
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
  if (!url) { console.error('DATABASE_URL 未配置'); process.exit(1); }
  const pg = (await import('pg')).default;
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const applied = await applyP13Migrations(client);
    console.log(`[p13-migrate] ${applied.length > 0 ? applied.join(', ') : '已全部就位'}：P13 迁移完成`);
  } finally {
    await client.end();
  }
}
