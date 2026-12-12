/**
 * 逻辑备份：把 public schema 所有表的行导出为带校验和的 JSON。
 *
 * 不依赖本机是否安装 pg_dump（本机 embedded-postgres 就不带它）；
 * 真实数据来自 DATABASE_URL，空表也会记录列信息，便于 restore.mjs 精确重建。
 *
 * P6.1：所有表在同一个 REPEATABLE READ READ ONLY 快照中读取，避免逐表读取期间
 * 数据漂移造成「表 A 是旧状态、表 B 是新状态」的不一致备份。
 * 备份文件与校验和设为 0600（仅当前用户可读），含凭证密文，禁止提交进仓库。
 *
 *   npm run db:backup                    # 明文 JSON（兼容历史）
 *   npm run db:backup -- --encrypt       # AES-256-GCM 加密，需 BACKUP_ENCRYPTION_KEY
 *
 * P8.6：加密格式 `wgbk2:<kdf>:<salt>:<iv>:<tag>:<ciphertext>`，密钥独立于
 * SESSION_SECRET/APP_ENCRYPTION_KEY；密钥不写文件/日志/仓库。restore 按文件头自动识别。
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { register } from 'node:module';
import path from 'node:path';
import pg from 'pg';
import { describeConnectionTarget } from './db-target.mjs';
register('./ts-test-loader.mjs', import.meta.url);
const { sealBackup, hasBackupKey } = await import('../lib/crypto/backup.ts');

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL 未配置：先 npm run db:dev，并把它写进 .env.local');
  process.exit(1);
}

const client = new pg.Client({ connectionString: url });
const quote = (name) => `"${String(name).replace(/"/g, '""')}"`;
const FILE_MODE = 0o600;

try {
  await client.connect();
  console.log(`[backup] 目标：${describeConnectionTarget(url)}`);
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');

  const { rows: tableRows } = await client.query(
    `select table_name from information_schema.tables
     where table_schema='public' and table_type='BASE TABLE' order by table_name`,
  );
  const tables = {};
  let total = 0;
  for (const { table_name: table } of tableRows) {
    const { rows } = await client.query(`select * from ${quote(table)}`);
    const { rows: cols } = await client.query(
      `select column_name, data_type from information_schema.columns
       where table_schema='public' and table_name=$1 order by ordinal_position`,
      [table],
    );
    tables[table] = {
      columns: cols.map((c) => ({ name: c.column_name, type: c.data_type })),
      rows,
    };
    total += rows.length;
  }
  await client.query('COMMIT');

  const encrypt = process.argv.includes('--encrypt');
  if (encrypt && !hasBackupKey()) throw new Error('--encrypt 需要 BACKUP_ENCRYPTION_KEY');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
  const dir = path.resolve(process.cwd(), 'backups');
  await mkdir(dir, { recursive: true });

  const body = JSON.stringify(
    { format: 'wengao-backup-v1', createdAt: new Date().toISOString(), tableCount: tableRows.length, rowCount: total, tables },
    null,
    2,
  );
  let payload;
  let ext;
  if (encrypt) {
    payload = sealBackup(body + '\n');
    ext = '.wgbk2';
  } else {
    payload = body + '\n';
    ext = '.json';
  }
  const file = path.join(dir, `wengao-${stamp}${ext}`);
  await writeFile(file, payload, { encoding: 'utf8', mode: FILE_MODE });
  const checksum = createHash('sha256').update(payload).digest('hex');
  await writeFile(`${file}.sha256`, `${checksum}  ${path.basename(file)}\n`, { encoding: 'utf8', mode: FILE_MODE });
  console.log(`[backup] ${path.relative(process.cwd(), file)}（${tableRows.length} 表 / ${total} 行，快照事务${encrypt ? '，AES-256-GCM 加密' : ''}）`);
  console.log(`[backup] SHA-256 ${checksum}；文件权限 0600`);
} catch (error) {
  await client.query('ROLLBACK').catch(() => undefined);
  console.error(`[backup] 失败：${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
