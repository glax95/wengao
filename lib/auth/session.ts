import 'server-only';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { SESSION_COOKIE, verifyOwnerId } from './token';

/** 读当前作者编号；没有会话返回 null。 */
export async function getOwnerId(): Promise<string | null> {
  const store = await cookies();
  const raw = store.get(SESSION_COOKIE)?.value;
  if (!raw) return null;
  return verifyOwnerId(raw, process.env.SESSION_SECRET);
}

/**
 * 需要登录态的服务端入口用它。middleware 已经保证每个页面请求都有 cookie，
 * 这里再校验一次签名——middleware 只做粗粒度判断，真权限必须在数据层再查。
 */
export async function requireOwnerId(): Promise<string> {
  const id = await getOwnerId();
  if (!id) redirect('/');
  return id;
}
