/**
 * 建表脚本：把 db/schema.sql 执行到 DATABASE_URL 指向的库。
 *
 * 为什么不用 drizzle-kit：这个项目的结构稳定、表少，一份可重复执行的 SQL
 * 比迁移目录更好审。schema.sql 与 lib/db/schema.ts 必须同步改。
 *
 *   npm run db:migrate          # 建表（IF NOT EXISTS，可重复跑）
 *   npm run db:reset            # 删表重建（会清空数据，仅本地用）
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL 未配置。本地先跑 npm run db:dev，再把连接串写进 .env.local');
  process.exit(1);
}

const reset = process.argv.includes('--reset');
const sqlPath = path.resolve(process.cwd(), 'db/schema.sql');
const sqlText = await readFile(sqlPath, 'utf8');

const client = new pg.Client({ connectionString: url });
await client.connect();

try {
  if (reset) {
    console.log('[migrate] 删除旧表 …');
    await client.query(
      'DROP TABLE IF EXISTS rule_preferences, ablation_evaluations, ablation_versions, ablation_experiments, rule_meta, llm_settings, project_revisions, llm_quotas, growth_experiments, work_metrics, works, style_profiles, knowledge_sources, idea_cards, agent_tasks, messages, rule_judgments, project_rules, rules, audits, interviews, chapters, projects, users CASCADE',
    );
  }
  await client.query(sqlText);
  const { rows } = await client.query(
    "select table_name from information_schema.tables where table_schema = 'public' order by table_name",
  );
  console.log('[migrate] 完成，当前表：', rows.map((r) => r.table_name).join(', '));
} finally {
  await client.end();
}
