/**
 * P6.1 数据库连接目标共用判定（migrate / restore / backup 共用）。
 *
 * 破坏性脚本的「本机库」判定必须比 pg 驱动更保守：
 * - URL 里的 host / port / hostaddr 会覆盖 hostname，带这些参数一律按生产处理；
 * - 解析失败、IPv6 写法异常、非回环地址一律按生产处理；
 * - 对外只打印脱敏的 host/db，不打印账号与密码。
 */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

export function parseConnectionTarget(conn) {
  try {
    const u = new URL(conn);
    const overrides = ['host', 'port', 'hostaddr'].filter((key) => u.searchParams.has(key));
    const rawHost = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
    return {
      ok: true,
      host: rawHost,
      database: decodeURIComponent(u.pathname.replace(/^\//, '')) || '(未指定)',
      overrides,
    };
  } catch {
    return { ok: false, host: '(无法解析)', database: '(未指定)', overrides: [] };
  }
}

/** 宁可误拒绝：任何可疑项都视为生产库。 */
export function isProductionConnection(conn) {
  const target = parseConnectionTarget(conn);
  if (!target.ok || target.overrides.length > 0) return true;
  return !LOCAL_HOSTS.has(target.host);
}

/** 给日志用的脱敏目标：只有 host/db 与是否带覆盖参数，不含账号密码。 */
export function describeConnectionTarget(conn) {
  const target = parseConnectionTarget(conn);
  const kind = isProductionConnection(conn) ? '生产或非本机库' : '本机回环库';
  const overrideText = target.overrides.length ? `；含覆盖参数 ${target.overrides.join(',')}` : '';
  return `host=${target.host} db=${target.database}（${kind}${overrideText}）`;
}
