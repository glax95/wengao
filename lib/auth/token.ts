/**
 * 会话令牌：浏览器里只存一个匿名作者编号 + HMAC 签名。
 *
 * 为什么不用邮箱密码：这是一个本地优先的写作工具，v1 不做账号体系。
 * 但「不同浏览器的稿子不能互相看见」必须成立，所以编号要签名，防止随手改 cookie
 * 读到别人的稿子。签名密钥只来自环境变量，代码里没有任何默认值。
 *
 * 这个文件同时被 Edge（middleware）与 Node（Server Component）引用，
 * 因此只用 Web Crypto，不碰 node:crypto。
 */

export const SESSION_COOKIE = 'wg_author';

const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hmac(value: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(value));
  return toBase64Url(new Uint8Array(sig));
}

/** 生成 cookie 值：`<uuid>.<签名>`。没有密钥时退回裸 uuid（仅本地开发）。 */
export async function signOwnerId(id: string, secret: string | undefined): Promise<string> {
  if (!secret) return id;
  return `${id}.${await hmac(id, secret)}`;
}

/** 校验 cookie 值，返回作者编号；签名不符返回 null。 */
export async function verifyOwnerId(
  token: string,
  secret: string | undefined,
): Promise<string | null> {
  const [id, sig] = token.split('.');
  if (!id) return null;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  if (!secret) return id;
  if (!sig) return null;
  const expected = await hmac(id, secret);
  return sig === expected ? id : null;
}

/** 新作者编号。 */
export function newOwnerId(): string {
  return crypto.randomUUID();
}
