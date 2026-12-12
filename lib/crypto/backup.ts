import 'server-only';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * P8.6 备份文件加密（wgbk2）。格式：wgbk2:<kdf>:<salt>:<iv>:<tag>:<ciphertext>
 * 密钥来自独立 BACKUP_ENCRYPTION_KEY，与 SESSION_SECRET/APP_ENCRYPTION_KEY 都不同。
 * 用 salt+口令派生 32 字节密钥；GCM tag 同时保证机密性与完整性（错误密钥/篡改都会失败）。
 */

const HEADER = 'wgbk2';
const KDF = 'sha256';

export function hasBackupKey(): boolean {
  return Boolean(process.env.BACKUP_ENCRYPTION_KEY?.trim());
}

function keyOf(salt: Buffer): Buffer {
  const keyMaterial = process.env.BACKUP_ENCRYPTION_KEY?.trim();
  if (!keyMaterial) throw new Error('BACKUP_ENCRYPTION_KEY 未配置');
  return createHash('sha256').update(salt).update(Buffer.from(keyMaterial, 'utf8')).digest();
}

/** 明文 → wgbk2 密文串。 */
export function sealBackup(plain: string): string {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyOf(salt), iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [HEADER, KDF, salt.toString('base64'), iv.toString('base64'), tag.toString('base64'), ciphertext.toString('base64')].join(':');
}

/** 判断是否为加密备份文件头。 */
export function isEncryptedBackup(raw: string): boolean {
  return raw.startsWith(`${HEADER}:`);
}

/**
 * wgbk2 密文 → 明文；格式错/密钥错/tag 校验失败一律抛错，由脚本转成「拒绝恢复」，
 * 绝不在 TRUNCATE/INSERT 前放行不可信内容。
 */
export function openBackup(raw: string): string {
  const parts = raw.trim().split(':');
  if (parts.length !== 6 || parts[0] !== HEADER) throw new Error('wgbk2 格式不对');
  const [, kdf, saltB64, ivB64, tagB64, dataB64] = parts as [string, string, string, string, string, string];
  if (kdf !== KDF) throw new Error('不支持的 KDF');
  const salt = Buffer.from(saltB64, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', keyOf(salt), Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
}
