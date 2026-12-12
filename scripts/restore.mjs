/**
 * 从 backup.mjs 的逻辑备份恢复到 DATABASE_URL 指向的库。
 *
 * 破坏性操作：必须显式带 --i-know-this-overwrites。
 * 全过程单事务：任何一张表插入失败都会 ROLLBACK，不留半截数据。
 * 按外键拓扑排序插入（父表先于子表），自引用边忽略后按备份顺序插入。
 *
 *   node --env-file=.env.local scripts/restore.mjs --file backups/wengao-xxx.json --i-know-this-overwrites
 */
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { register } from 'node:module';
import path from 'node:path';
import pg from 'pg';
import { describeConnectionTarget, isProductionConnection } from './db-target.mjs';
register('./ts-test-loader.mjs', import.meta.url);
const { isEncryptedBackup, openBackup } = await import('../lib/crypto/backup.ts');

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL 未配置');
  process.exit(1);
}
const args = process.argv.slice(2);
const fileArg = args.indexOf('--file');
const file = fileArg >= 0 ? args[fileArg + 1] : '';
if (!file || !args.includes('--i-know-this-overwrites')) {
  console.error('用法：node scripts/restore.mjs --file <备份.json> --i-know-this-overwrites');
  process.exit(2);
}
// P6.1：与 migrate 共用生产目标判定，覆盖参数 ?host/port/hostaddr 不再能绕过。
console.log(`[restore] 目标：${describeConnectionTarget(url)}`);
if (isProductionConnection(url) && process.env.ALLOW_PRODUCTION_RESTORE !== '1') {
  console.error('拒绝恢复到非本机库或生产库：确认是灾备演练后，另设 ALLOW_PRODUCTION_RESTORE=1 再执行。');
  process.exit(2);
}

const rawBuffer = await readFile(path.resolve(process.cwd(), file));
const raw = rawBuffer.toString('utf8');
const sidecar = `${path.resolve(process.cwd(), file)}.sha256`;
let checksumOk = true;
try {
  const expected = (await readFile(sidecar, 'utf8')).trim().split(/\s+/)[0];
  // 逐字节校验（Buffer 而非字符串），不能 trimEnd：尾部追加空格也必须被发现。
  checksumOk = expected === createHash('sha256').update(rawBuffer).digest('hex');
} catch {
  checksumOk = false;
}
if (!checksumOk) {
  console.error('备份校验和不匹配：文件可能被改动，拒绝恢复');
  process.exit(2);
}
// P8.6：加密备份先按文件头解密（GCM tag 校验 = 错误密钥/篡改在进入 schema 检查前就失败）。
let jsonText = raw;
if (isEncryptedBackup(raw)) {
  if (!process.env.BACKUP_ENCRYPTION_KEY?.trim()) {
    console.error('这是加密备份（wgbk2），需要 BACKUP_ENCRYPTION_KEY 才能恢复');
    process.exit(2);
  }
  try {
    jsonText = openBackup(raw);
    console.log('[restore] 已解密加密备份（wgbk2/sha256）');
  } catch {
    console.error('加密备份解密失败：密钥错误或文件被篡改，拒绝恢复');
    process.exit(2);
  }
}
let backup;
try {
  backup = JSON.parse(jsonText);
} catch {
  console.error('备份 JSON 无法解析');
  process.exit(2);
}
if (backup.format !== 'wengao-backup-v1' || !backup.tables) {
  console.error('备份格式不对或版本不支持');
  process.exit(2);
}

const quote = (name) => `"${String(name).replace(/"/g, '""')}"`;
const client = new pg.Client({ connectionString: url });
let committed = false;
try {
  await client.connect();
  await client.query('BEGIN');

  const { rows: currentRows } = await client.query(
    `select table_name from information_schema.tables
     where table_schema='public' and table_type='BASE TABLE' order by table_name`,
  );
  const current = currentRows.map((r) => r.table_name);
  const backupNames = Object.keys(backup.tables).sort();
  const missing = current.filter((t) => !backupNames.includes(t));
  const extra = backupNames.filter((t) => !current.includes(t));
  if (missing.length || extra.length) {
    throw new Error(
      `备份与目标库表结构不一致（目标多出 ${missing.join(',') || '无'}；备份多出 ${extra.join(',') || '无'}）。请先迁移到同一版本再恢复。`,
    );
  }

  // 表名相同也可能列不同（备份来自旧版本）。逐列比对，避免半路插入失败或静默丢字段。
  const { rows: colRows } = await client.query(
    `select table_name, column_name, data_type from information_schema.columns
     where table_schema='public' order by table_name, ordinal_position`,
  );
  const currentCols = new Map();
  for (const c of colRows) {
    if (!currentCols.has(c.table_name)) currentCols.set(c.table_name, new Map());
    currentCols.get(c.table_name).set(c.column_name, c.data_type);
  }
  for (const table of backupNames) {
    const expected = new Map((backup.tables[table].columns ?? []).map((c) => [c.name, c.type]));
    const actual = currentCols.get(table) ?? new Map();
    const diff = [...new Set([...expected.keys(), ...actual.keys()])].filter(
      (name) => expected.get(name) !== actual.get(name),
    );
    if (diff.length) {
      throw new Error(`表 ${table} 列结构不一致：${diff.join(', ')}。请先迁移到备份对应版本。`);
    }
  }

  // 拓扑排序：父表先插、子表后插；自引用不影响批量插入。
  const { rows: fks } = await client.query(
    `select child.relname as child, parent.relname as parent
     from pg_constraint c
     join pg_class child on child.oid=c.conrelid
     join pg_class parent on parent.oid=c.confrelid
     where c.contype='f'
       and child.relnamespace='public'::regnamespace
       and parent.relnamespace='public'::regnamespace`,
  );
  const children = new Map(backupNames.map((t) => [t, []]));
  const indegree = new Map(backupNames.map((t) => [t, 0]));
  for (const { child, parent } of fks) {
    if (!children.has(child) || !children.has(parent) || child === parent) continue;
    children.get(parent).push(child);
    indegree.set(child, indegree.get(child) + 1);
  }
  const queue = backupNames.filter((t) => indegree.get(t) === 0);
  const order = [];
  while (queue.length) {
    const table = queue.shift();
    order.push(table);
    for (const child of children.get(table)) {
      indegree.set(child, indegree.get(child) - 1);
      if (indegree.get(child) === 0) queue.push(child);
    }
  }
  if (order.length !== backupNames.length) {
    throw new Error('外键存在环，无法安全恢复；请人工核对备份');
  }

  await client.query(`TRUNCATE TABLE ${current.map(quote).join(', ')} RESTART IDENTITY CASCADE`);
  let restored = 0;
  for (const table of order) {
    const spec = backup.tables[table];
    const cols = spec.columns ?? [];
    if (!cols.length) continue;
    const jsonCols = new Set(cols.filter((c) => c.type === 'json' || c.type === 'jsonb').map((c) => c.name));
    const colSql = cols.map((c) => quote(c.name)).join(', ');
    for (const row of spec.rows ?? []) {
      const values = cols.map((c) => {
        const value = row[c.name] ?? null;
        if (value !== null && jsonCols.has(c.name) && typeof value !== 'string') return JSON.stringify(value);
        return value;
      });
      const params = values.map((_, i) => `$${i + 1}`).join(', ');
      await client.query(`INSERT INTO ${quote(table)} (${colSql}) VALUES (${params})`, values);
      restored += 1;
    }
  }
  await client.query('COMMIT');
  committed = true;
  console.log(`[restore] 已恢复 ${order.length} 表 / ${restored} 行（事务提交）`);
} catch (error) {
  if (!committed) await client.query('ROLLBACK').catch(() => undefined);
  console.error(`[restore] 失败，事务已回滚：${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
