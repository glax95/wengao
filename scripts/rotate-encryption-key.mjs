/**
 * P8.7 数据加密密钥轮换：把历史 v1 密文（依赖 SESSION_SECRET）迁到 v2（独立 APP_ENCRYPTION_KEY）。
 *
 * 默认 dry-run：只扫描并统计 v1/v2/不可读，不改任何行、不打印明文或密文。
 * --apply：逐行事务重写；解密失败的行保留原密文并计入失败；全程不在日志打印密钥/明文/密文。
 * 前置：SESSION_SECRET（读 v1）与 APP_ENCRYPTION_KEY（写 v2）都必须配置，否则拒绝 --apply。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

const envText = readFileSync(path.resolve(process.cwd(), '.env.local'), 'utf8');
for (const key of ['DATABASE_URL', 'SESSION_SECRET', 'APP_ENCRYPTION_KEY']) {
  const m = envText.match(new RegExp(`^${key}=(.*)$`, 'm'));
  if (m && !process.env[key]) process.env[key] = m[1].trim();
}
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL 未配置'); process.exit(1); }
register('./ts-test-loader.mjs', import.meta.url);

const pg = (await import('pg')).default;
const { decryptSecretDetailed, encryptSecret, hasAppKey } = await import('../lib/crypto/secret.ts');

const apply = process.argv.includes('--apply');
if (apply && !hasAppKey()) {
  console.error('APP_ENCRYPTION_KEY 未配置，拒绝轮换');
  process.exit(2);
}
if (apply && !process.env.SESSION_SECRET) {
  console.error('SESSION_SECRET 未配置，无法读取历史 v1 密文，拒绝轮换');
  process.exit(2);
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();

function classify(stored) {
  if (!stored) return 'empty';
  if (stored.startsWith('v1:')) return 'v1';
  if (stored.startsWith('v2:')) return 'v2';
  return 'unsupported';
}

try {
  const targets = [
    { table: 'llm_settings', column: 'api_key_encrypted', id: 'owner_id' },
    { table: 'knowledge_sources', column: 'credential', id: 'id' },
  ];
  const report = {};
  for (const target of targets) {
    const { rows } = await client.query(`select ${target.id} as id, ${target.column} as val from ${target.table}`);
    const stat = { v1: 0, v2: 0, empty: 0, unsupported: 0, rotated: 0, failed: 0, kept: 0 };
    for (const row of rows) {
      const kind = classify(row.val);
      stat[kind] = (stat[kind] ?? 0) + 1;
      if (!apply || kind !== 'v1') continue;
      const outcome = decryptSecretDetailed(row.val);
      if (outcome.status !== 'ok') { stat.failed += 1; continue; }
      const rotated = encryptSecret(outcome.plain);
      if (!rotated.startsWith('v2:')) { stat.failed += 1; continue; }
      // 逐行事务更新；带原密文条件，避免并发下覆盖别人已轮换的值。
      await client.query('BEGIN');
      try {
        const res = await client.query(
          `update ${target.table} set ${target.column}=$2 where ${target.id}=$1 and ${target.column}=$3 returning ${target.id}`,
          [row.id, rotated, row.val],
        );
        if (res.rowCount === 1) stat.rotated += 1; else stat.kept += 1;
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        stat.failed += 1;
      }
    }
    report[`${target.table}.${target.column}`] = stat;
  }
  console.log(`[rotate-encryption-key] ${apply ? 'APPLY' : 'DRY-RUN'} 报告（无明文/密文输出）:`);
  console.log(JSON.stringify(report, null, 2));
  if (!apply) console.log('提示：确认无误后加 --apply 执行轮换');
} finally {
  await client.end();
}
