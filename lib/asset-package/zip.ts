import 'server-only';

/**
 * 最小 ZIP 容器读写（P8.6 项目资产包）。仅 store 模式（不压缩），用 Node 内置能力，
 * 不新增第三方依赖。带 Zip Bomb 防护：文件数/单文件/解压总量/路径安全上限。
 * 资产包本身可再经 backup 加密层保护；ZIP 内不放任何密钥明文。
 */

export type ZipEntry = { name: string; data: Buffer };

export const ZIP_LIMITS = {
  maxFiles: 300,
  maxEntryBytes: 12 * 1024 * 1024, // 单文件 12MB
  maxTotalBytes: 40 * 1024 * 1024, // 解压总量 40MB
  maxArchiveBytes: 20 * 1024 * 1024, // 归档文件本身 20MB
  maxNameBytes: 512,
} as const;

/** CRC32（IEEE 802.3），避免新增依赖。 */
function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i] ?? 0;
    for (let k = 0; k < 8; k += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 编码：条目 → store 模式 ZIP Buffer。 */
export function encodeZip(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(0, 8); // store
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0, 12); // date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, entry.data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + entry.data.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, ...centrals, end]);
}

/** 解码：ZIP Buffer → 条目；任何越界/非法/超限都抛错。 */
export function decodeZip(archive: Buffer): ZipEntry[] {
  if (archive.length > ZIP_LIMITS.maxArchiveBytes) throw new Error('资产包过大');
  if (archive.length < 22) throw new Error('资产包不是合法 ZIP');
  // 找 EOCD（允许尾部注释，最多 64KB）。
  let eocd = -1;
  const min = Math.max(0, archive.length - 22 - 65535);
  for (let i = archive.length - 22; i >= min; i -= 1) {
    if (archive.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('找不到 ZIP 结束记录');
  const count = archive.readUInt16LE(eocd + 10);
  const centralOffset = archive.readUInt32LE(eocd + 16);
  if (count > ZIP_LIMITS.maxFiles || count === 0) throw new Error('资产包文件数异常');
  if (centralOffset > archive.length) throw new Error('中央目录偏移越界');

  const entries: ZipEntry[] = [];
  let total = 0;
  let pos = centralOffset;
  for (let i = 0; i < count; i += 1) {
    if (pos + 46 > archive.length || archive.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('中央目录条目损坏');
    }
    const method = archive.readUInt16LE(pos + 10);
    const crc = archive.readUInt32LE(pos + 16);
    const compSize = archive.readUInt32LE(pos + 20);
    const nameLen = archive.readUInt16LE(pos + 28);
    const extraLen = archive.readUInt16LE(pos + 30);
    const commentLen = archive.readUInt16LE(pos + 32);
    const localOffset = archive.readUInt32LE(pos + 42);
    if (nameLen > ZIP_LIMITS.maxNameBytes) throw new Error('文件名过长');
    const name = archive.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    if (name.includes('..') || name.startsWith('/') || name.includes('\\')) throw new Error('非法文件路径');
    if (method !== 0) throw new Error('仅支持未压缩资产包'); // 防 Zip Bomb：拒绝 deflate 等
    if (compSize > ZIP_LIMITS.maxEntryBytes) throw new Error('单文件过大');
    total += compSize;
    if (total > ZIP_LIMITS.maxTotalBytes) throw new Error('解压总量过大');
    if (localOffset + 30 > archive.length || archive.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error('本地文件头损坏');
    }
    const localNameLen = archive.readUInt16LE(localOffset + 26);
    const localExtraLen = archive.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const data = Buffer.from(archive.subarray(dataStart, dataStart + compSize));
    if (crc32(data) !== crc) throw new Error(`文件校验失败：${name}`);
    entries.push({ name, data });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}
