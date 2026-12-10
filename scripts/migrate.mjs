/**
 * 版本化迁移（P6-4 机制，P6-2 首次使用）。
 *
 * 执行顺序：db/schema.sql 基线 → db/migrations/*.sql 按文件名升序。
 * 每个 migration 在单个事务内执行，用 PostgreSQL advisory lock 串行化；
 * 版本与 checksum 记入 schema_migrations，已执行版本跳过，checksum 不一致立即报错停止。
 *
 *   npm run db:migrate          # 建表 / 应用未执行迁移（可重复跑）
 *   npm run db:reset            # 删表重建，仅供本地，生产连接串会拒绝
 *
 * 为什么不用 drizzle-kit：项目表结构稳定，SQL 迁移可读可审；schema.sql 与 lib/db/schema.ts
 * 必须同步。P6 之后所有新表走 db/migrations/，不再改旧表列。
 */
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL 未配置。本地先跑 npm run db:dev，再把连接串写进 .env.local');
  process.exit(1);
}

/** 生产判定：非本机回环地址即视为生产，禁止 reset。 */
function isProduction(conn) {
  try {
    const u = new URL(conn);
    // pg 驱动会用 query 里的 host/port 覆盖 URL host；带这些参数一律按生产拒绝，
    // 否则 `postgres://u@localhost/db?host=prod.neon.tech` 会绕过本地判定打到线上。
    if (u.searchParams.has('host') || u.searchParams.has('port') || u.searchParams.has('hostaddr')) {
      return true;
    }
    const host = u.hostname.replace(/^\[|\]$/g, ''); // URL.hostname 对 IPv6 会带方括号
    return !['127.0.0.1', 'localhost', '::1'].includes(host);
  } catch {
    return true; // 解析不出来一律按生产处理，宁可拒绝
  }
}

const reset = process.argv.includes('--reset');
if (reset && isProduction(url)) {
  console.error('[migrate] 拒绝：生产连接串（或带 host/port 覆盖参数）上执行 db:reset 会清空真实数据。已停止。');
  process.exit(2);
}

const basePath = path.resolve(process.cwd(), 'db/schema.sql');
const migrationsDir = path.resolve(process.cwd(), 'db/migrations');
const baseSql = await readFile(basePath, 'utf8');
const files = (await readdir(migrationsDir).catch(() => []))
  .filter((f) => f.endsWith('.sql'))
  .sort();
const checksumOf = (text) => createHash('sha256').update(text).digest('hex');

const client = new pg.Client({ connectionString: url });
await client.connect();

try {
  if (reset) {
    console.log('[migrate] 本地 reset：删除旧表 …');
    await client.query(
      'DROP TABLE IF EXISTS ablation_conclusions, ablation_provenance, writing_context_snapshots, agent_handoffs, llm_calls, schema_migrations, rule_preferences, ablation_evaluations, ablation_versions, ablation_experiments, rule_meta, llm_settings, project_revisions, llm_quotas, growth_experiments, work_metrics, works, style_profiles, knowledge_sources, idea_cards, agent_tasks, messages, rule_judgments, project_rules, rules, audits, interviews, chapters, projects, users CASCADE',
    );
  }

  // 基线与迁移都放进一个事务：任一 migration 失败则整批回滚，不留半套状态。
  await client.query('BEGIN');
  try {
    // advisory lock 串行化并发迁移进程；事务结束自动释放。
    await client.query('SELECT pg_advisory_xact_lock($1)', [202612100001]);

    await client.query(baseSql);

    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        version text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`,
    );

    for (const file of files) {
      const version = file.replace(/\.sql$/, '');
      const sql = await readFile(path.join(migrationsDir, file), 'utf8');
      const checksum = checksumOf(sql);
      const { rows } = await client.query(
        'SELECT checksum FROM schema_migrations WHERE version = $1',
        [version],
      );
      if (rows.length > 0) {
        if (rows[0].checksum !== checksum) {
          throw new Error(`迁移 ${version} 的 checksum 与已应用记录不一致：可能被篡改或修改，已停止`);
        }
        console.log(`[migrate] 跳过已应用迁移 ${version}`);
        continue;
      }
      await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)',
        [version, checksum],
      );
      console.log(`[migrate] 应用迁移 ${version}`);
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }

  const { rows } = await client.query(
    "select table_name from information_schema.tables where table_schema = 'public' order by table_name",
  );
  console.log('[migrate] 完成，当前表：', rows.map((r) => r.table_name).join(', '));
} finally {
  await client.end();
}
