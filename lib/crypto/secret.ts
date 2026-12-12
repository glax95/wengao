import 'server-only';
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * 服务端敏感字段加密（决策 Q8，P8.7 密钥分离）。
 *
 * 历史 v1：密钥从 SESSION_SECRET 派生（sha256），格式 `v1:<iv>:<tag>:<ct>`。
 * 新增 v2：密钥来自独立 APP_ENCRYPTION_KEY（可直接是 base64 32 字节，或口令派生），
 *         格式 `v2:<keyId>:<iv>:<tag>:<ct>`，keyId 支持平滑轮换。
 *
 * 纪律：
 * - 新写入优先用 v2（配了 APP_ENCRYPTION_KEY 时），未配置时回落 v1，绝不写明文；
 * - v1 密文继续用 SESSION_SECRET 读，保证历史数据与会话签名密钥可分别轮换；
 * - decryptSecret 维持原签名（不可读返回空串），详细状态用 decryptSecretDetailed 供轮换工具；
 * - 绝不把密钥/明文/错误细节泄露给调用方或日志。
 */

const V1_PREFIX = 'v1:';
const V2_PREFIX = 'v2:';
const DEFAULT_KEY_ID = 'v2';

export type DecryptOutcome =
  | { status: 'ok'; plain: string; version: 'v1' | 'v2' }
  | { status: 'empty' }
  | { status: 'unreadable' }
  | { status: 'unsupported_version' };

function keyFromSession(): Buffer {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error('SESSION_SECRET 未配置，无法解密历史数据');
  return createHash('sha256').update(secret).digest();
}

/** 解析 APP_ENCRYPTION_KEY：优先当作 base64 的 32 字节原始密钥，否则按口令 sha256 派生。 */
function appKey(): Buffer {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error('APP_ENCRYPTION_KEY 未配置');
  const trimmed = raw.trim();
  try {
    const decoded = Buffer.from(trimmed, 'base64');
    if (decoded.length === 32) return decoded;
  } catch {
    /* 落到口令派生 */
  }
  return createHash('sha256').update(trimmed).digest();
}

export function hasAppKey(): boolean {
  return Boolean(process.env.APP_ENCRYPTION_KEY?.trim());
}

export function currentKeyId(): string {
  return process.env.APP_ENCRYPTION_KEY_ID?.trim() || DEFAULT_KEY_ID;
}

function seal(plain: string, key: Buffer, prefix: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${prefix}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

/** 明文 → 密文；空串原样返回（表示无凭证）。优先 v2，未配独立密钥时回落 v1。 */
export function encryptSecret(plain: string): string {
  if (!plain) return '';
  if (hasAppKey()) {
    const keyId = currentKeyId();
    const body = seal(plain, appKey(), '');
    return `${V2_PREFIX}${keyId}:${body}`;
  }
  return seal(plain, keyFromSession(), V1_PREFIX);
}

/** 解密一段密文，返回结构化状态；不抛细节。 */
export function decryptSecretDetailed(stored: string): DecryptOutcome {
  if (!stored) return { status: 'empty' };
  try {
    if (stored.startsWith(V1_PREFIX)) {
      const parts = stored.slice(V1_PREFIX.length).split(':');
      if (parts.length !== 3 || parts.some((p) => !p)) return { status: 'unreadable' };
      const [ivB64, tagB64, dataB64] = parts as [string, string, string];
      const decipher = createDecipheriv('aes-256-gcm', keyFromSession(), Buffer.from(ivB64, 'base64'));
      decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
      const plain = Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]);
      return { status: 'ok', plain: plain.toString('utf8'), version: 'v1' };
    }
    if (stored.startsWith(V2_PREFIX)) {
      const parts = stored.slice(V2_PREFIX.length).split(':');
      if (parts.length !== 4 || parts.some((p) => !p)) return { status: 'unreadable' };
      const [, ivB64, tagB64, dataB64] = parts as [string, string, string, string];
      const decipher = createDecipheriv('aes-256-gcm', appKey(), Buffer.from(ivB64, 'base64'));
      decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
      const plain = Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]);
      return { status: 'ok', plain: plain.toString('utf8'), version: 'v2' };
    }
    return { status: 'unsupported_version' };
  } catch {
    // 区分「没有密钥配置」与「密文损坏」：前者也是 unreadable，调用方不该把不可读当成未配置。
    return { status: 'unreadable' };
  }
}

/** 密文 → 明文；任何不可读都返回空串，保持既有调用方签名不变。 */
export function decryptSecret(stored: string): string {
  const outcome = decryptSecretDetailed(stored);
  return outcome.status === 'ok' ? outcome.plain : '';
}

/** 供测试核对：两段密文即使明文相同也应不同（随机 IV）。 */
export function ciphertextsDiffer(a: string, b: string): boolean {
  if (!a || !b) return false;
  const ta = Buffer.from(a);
  const tb = Buffer.from(b);
  return ta.length === tb.length ? !timingSafeEqual(ta, tb) : ta.length !== tb.length;
}
