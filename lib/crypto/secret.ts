import 'server-only';
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * 外部知识源凭证的服务端加密（决策 Q8）。
 *
 * 密钥从 SESSION_SECRET 派生，不单独存一份；密文带 v1 前缀与随机 IV，
 * 解密时可校验 authTag。凭证只以密文入库，任何列表/页面都不返回明文字段。
 * 生产必须配 SESSION_SECRET，缺它时拒绝加解密，不退回明文。
 */

const PREFIX = 'v1:';

function keyOf(): Buffer {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error('SESSION_SECRET 未配置，无法安全存储凭证');
  return createHash('sha256').update(secret).digest();
}

/** 明文 → 密文；空串原样返回（表示无凭证）。 */
export function encryptSecret(plain: string): string {
  if (!plain) return '';
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyOf(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

/** 密文 → 明文；格式不对或校验失败返回空串，不抛给调用方泄露细节。 */
export function decryptSecret(stored: string): string {
  if (!stored) return '';
  if (!stored.startsWith(PREFIX)) return '';
  const parts = stored.slice(PREFIX.length).split(':');
  if (parts.length !== 3) return '';
  const [ivB64, tagB64, dataB64] = parts;
  if (!ivB64 || !tagB64 || !dataB64) return '';
  try {
    const iv = Buffer.from(ivB64, 'base64');
    const tag = Buffer.from(tagB64, 'base64');
    const data = Buffer.from(dataB64, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', keyOf(), iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(data), decipher.final()]);
    return plain.toString('utf8');
  } catch {
    return '';
  }
}

/** 供测试核对：两段密文即使明文相同也应不同（随机 IV）。 */
export function ciphertextsDiffer(a: string, b: string): boolean {
  if (!a || !b) return false;
  const ta = Buffer.from(a);
  const tb = Buffer.from(b);
  return ta.length === tb.length ? !timingSafeEqual(ta, tb) : ta.length !== tb.length;
}
