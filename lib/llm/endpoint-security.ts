import 'server-only';
import { createHash } from 'node:crypto';
import { lookup as systemLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';

/**
 * P6.1 模型端点安全：服务端 fetch 之前必须完成的静态校验 + DNS 校验 + 钉 IP 请求。
 *
 * 纪律：
 * - 普通用户填的 Base URL 只能指向 HTTPS 公网地址；回环/私有/链路本地/保留地址一律拒绝，
 *   同时覆盖 IPv4 十进制、八进制、十六进制与 IPv6 映射写法；
 * - DNS 解析出的每个 IP 都要过同一判定，防域名绕过；请求时钉住已验证 IP 并禁重定向；
 * - 内部自建服务只能来自管理员环境变量 LLM_ENDPOINT_ALLOWLIST 的精确白名单；
 * - 测试注入 fetch 时跳过 DNS 与钉 IP（不打真实网络），但静态规则与重定向检查仍在。
 */

export type DnsLookup = (
  hostname: string,
  options: { all: true; verbatim: boolean },
) => Promise<Array<{ address: string; family: number }>>;

export type EndpointEnv = Record<string, string | undefined>;

export type StaticCheck = {
  ok: boolean;
  reason: string;
  endpoint: string;
  host: string;
  allowlisted: boolean;
};

export type SafeEndpoint = StaticCheck & { pinnedIp: string | null };

/** 与 client.ts 的 endpointOf 同一套归一规则，放在本文件避免循环依赖。 */
export function endpointOfShared(baseUrl: string): string {
  let base = baseUrl.trim().replace(/\s+/g, '');
  base = base.replace(/\/+$/, '');
  if (/\/chat\/completions$/.test(base)) return base;
  if (/\/v1\/?$/.test(base)) return `${base.replace(/\/$/, '')}/chat/completions`;
  if (/\/api\/v3$/.test(base)) return `${base}/chat/completions`;
  return `${base}/v1/chat/completions`;
}

function allowlistOf(env: EndpointEnv, explicit?: string[]): string[] {
  const raw = explicit ?? (env.LLM_ENDPOINT_ALLOWLIST ?? process.env.LLM_ENDPOINT_ALLOWLIST ?? '').split(',');
  return raw.map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
}

function parseIpv4Number(host: string): bigint | null {
  const parts = host.split('.');
  if (parts.length === 1) {
    const text = host.toLowerCase();
    let value: bigint;
    try {
      value = text.startsWith('0x') ? BigInt(text) : /^\d+$/.test(text) ? BigInt(text) : BigInt(`0o${text}`);
    } catch {
      return null;
    }
    return value >= 0n && value <= 0xffffffffn ? value : null;
  }
  if (parts.length !== 4) return null;
  let result = 0n;
  for (const part of parts) {
    let value: bigint;
    try {
      value = part.startsWith('0x')
        ? BigInt(part)
        : /^\d+$/.test(part)
          ? BigInt(part.startsWith('0') && part.length > 1 ? `0o${part}` : part)
          : null as unknown as bigint;
    } catch {
      return null;
    }
    if (value === null || value < 0n || value > 255n) return null;
    result = result * 256n + value;
  }
  return result;
}

function isPrivateIpv4Number(value: bigint): boolean {
  const n = Number(value);
  const a = n >>> 24;
  const b = (n >>> 16) & 0xff;
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 0 || b === 168)) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

/** 只有「确实是 IPv4 且落在私有/保留段」才返回 true；不是 IPv4 写法一律 false。 */
function isPrivateIpv4(host: string): boolean {
  const value = parseIpv4Number(host);
  return value !== null && isPrivateIpv4Number(value);
}

/** ::ffff: 尾部可能是点分十进制，也可能是规范化的两个十六进制组（如 7f00:1）。 */
function ipv4MappedTailNumber(tail: string): bigint | null {
  if (/^[0-9a-f]{1,4}:[0-9a-f]{1,4}$/i.test(tail)) {
    const [high, low] = tail.split(':') as [string, string];
    return (BigInt(`0x${high}`) << 16n) | BigInt(`0x${low}`);
  }
  return parseIpv4Number(tail);
}

function isPrivateIpv6(host: string): boolean {
  const h = host.toLowerCase().split('%')[0] ?? '';
  if (h === '::' || h === '::1' || h === '::ffff:0:0') return true;
  if (/^f[cd]/.test(h) || /^fe[89ab]/.test(h)) return true; // fc00::/7、fe80::/10
  // 文档示例网段 2001:db8::/32 与 NAT64 前缀 64:ff9b::/96（含 64:ff9b:1::/48）都不可公网路由。
  if (h.startsWith('2001:db8:') || h.startsWith('64:ff9b:')) return true;
  if (h.startsWith('::ffff:')) {
    const value = ipv4MappedTailNumber(h.slice('::ffff:'.length));
    return value === null || isPrivateIpv4Number(value);
  }
  // IPv4 兼容式 ::/96：::7f00:1 == ::127.0.0.1，按尾部两个十六进制组拼回 IPv4 判定。
  if (h.startsWith('::')) {
    const rest = h.slice(2);
    if (/^[0-9a-f]{1,4}:[0-9a-f]{1,4}$/i.test(rest)) {
      const [high, low] = rest.split(':') as [string, string];
      return isPrivateIpv4Number((BigInt(`0x${high}`) << 16n) | BigInt(`0x${low}`));
    }
    if (rest.includes('.')) {
      const value = parseIpv4Number(rest);
      return value === null || isPrivateIpv4Number(value);
    }
  }
  return false;
}

/** 判定 DNS 解析结果是否为可公网路由地址；私有、回环、链路本地与保留网段一律 false。 */
export function isPublicIpAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !isPrivateIpv4(address);
  if (family === 6) return !isPrivateIpv6(address);
  return false;
}

/** 静态规则：不看 DNS，只判断 URL 写法本身是否允许。 */
export function checkStaticEndpoint(
  baseUrl: string,
  options: { env?: EndpointEnv; allowlist?: string[] } = {},
): StaticCheck {
  const env = options.env ?? process.env;
  const normalized = baseUrl.trim().replace(/\/+$/, '');
  const allowlisted = allowlistOf(env, options.allowlist).includes(normalized);
  let url: URL;
  try {
    url = new URL(normalized);
  } catch {
    return { ok: false, reason: 'Base URL 不是合法地址', endpoint: '', host: '', allowlisted };
  }
  const endpoint = endpointOfShared(normalized);
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  const base = { endpoint, host, allowlisted };
  if (url.username || url.password) {
    return { ok: false, reason: 'Base URL 不能内嵌账号密码', ...base };
  }
  if (['host', 'port', 'hostaddr'].some((key) => url.searchParams.has(key))) {
    return { ok: false, reason: 'Base URL 不能带 host/port/hostaddr 覆盖参数', ...base };
  }
  // 非标准端口只允许管理员白名单里的内部服务使用；https 的公网端点只认 443。
  if (!allowlisted && url.protocol === 'https:' && url.port && url.port !== '443') {
    return { ok: false, reason: 'Base URL 不能使用非标准端口（https 仅允许 443）', ...base };
  }
  // 明文 http 仅在非生产环境放行本机：localhost / *.localhost / 字面量私有 IPv4。
  // 非 IP 主机名（如 evil.com）解析失败不再是「私有」，不能借开发模式绕过 https 要求。
  const localHttpOk = env.NODE_ENV !== 'production' && url.protocol === 'http:'
    && (host === 'localhost' || host.endsWith('.localhost') || (isIP(host) === 4 && isPrivateIpv4(host)));
  if (url.protocol !== 'https:' && !(allowlisted || localHttpOk)) {
    return { ok: false, reason: 'Base URL 必须是 https:// 地址（本机开发可用 http://localhost）', ...base };
  }
  if (!host) return { ok: false, reason: 'Base URL 缺少主机名', ...base };
  if (!allowlisted) {
    if (isIP(host) === 4 && isPrivateIpv4(host)) {
      return { ok: false, reason: '模型地址不能指向本机、内网或保留网段', ...base };
    }
    if (isIP(host) === 6 && isPrivateIpv6(host)) {
      return { ok: false, reason: '模型地址不能指向 IPv6 本机或内网地址', ...base };
    }
  }
  return { ok: true, reason: '', ...base };
}

/** DNS 解析后再次校验，并给出请求时钉住的 IP。 */
export async function resolveSafeEndpoint(
  baseUrl: string,
  options: { env?: EndpointEnv; allowlist?: string[]; dnsLookup?: DnsLookup } = {},
): Promise<SafeEndpoint> {
  const checked = checkStaticEndpoint(baseUrl, options);
  if (!checked.ok) return { ...checked, pinnedIp: null };
  if (isIP(checked.host)) {
    return { ...checked, pinnedIp: checked.host };
  }
  const lookup = options.dnsLookup ?? (systemLookup as unknown as DnsLookup);
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookup(checked.host, { all: true, verbatim: true });
  } catch {
    return { ...checked, ok: false, reason: '模型地址无法解析，拒绝请求', pinnedIp: null };
  }
  if (!addresses.length) {
    return { ...checked, ok: false, reason: '模型地址没有可用解析结果', pinnedIp: null };
  }
  // 管理员白名单里的内部服务本就允许内网 IP：DNS 校验豁免，但仍钉住解析出的 IP，
  // 保持 Host / SNI 为原域名；非白名单域名任一解析到内网即拒。
  const unsafe = checked.allowlisted ? undefined : addresses.find((a) => !isPublicIpAddress(a.address));
  if (unsafe) {
    return { ...checked, ok: false, reason: '模型域名解析到内网或保留地址，拒绝请求', pinnedIp: null };
  }
  return { ...checked, pinnedIp: addresses[0]!.address };
}

/** 请求体哈希：审计只存摘要，不存明文 Prompt。 */
export function promptDigest(messages: Array<{ role: string; content: string }>): string {
  return createHash('sha256')
    .update(JSON.stringify(messages.map((m) => [m.role, m.content])))
    .digest('hex');
}

/** 钉住已验证 IP 的请求；Host / SNI 保留原域名，重定向由调用方按 manual 处理。 */
export async function pinnedFetch(url: string, init: RequestInit, pinnedIp: string): Promise<Response> {
  if (!pinnedIp) throw new Error('缺少已验证的模型 IP');
  const family = isIP(pinnedIp);
  if (!family) throw new Error('钉住的地址不是合法 IPv4/IPv6');
  const target = new URL(url);
  const transport = target.protocol === 'https:' ? https : http;
  const body = typeof init.body === 'string' ? init.body : undefined;
  const headers: Record<string, string> = { host: target.host };
  if (init.headers && typeof init.headers === 'object' && !Array.isArray(init.headers)) {
    for (const [key, value] of Object.entries(init.headers as Record<string, string>)) {
      headers[key.toLowerCase()] = String(value);
    }
  }
  return new Promise<Response>((resolve, reject) => {
    const request = transport.request(
      {
        protocol: target.protocol,
        hostname: target.hostname.replace(/^\[|\]$/g, ''),
        port: target.port || undefined,
        method: init.method ?? 'GET',
        path: `${target.pathname}${target.search}`,
        headers,
        // Node 20+ 默认 autoSelectFamily=true，会以 {all:true} 调用 lookup 并要求
        // 回调返回 [{address,family}]；旧调用签名则是 (err, address, family)。两种都兼容，
        // 避免钉 IP 请求在连接阶段抛 ERR_INVALID_IP_ADDRESS。
        lookup: ((_hostname: string, options: { all?: boolean }, callback: (
          error: Error | null,
          addressOrAddresses: string | Array<{ address: string; family: number }>,
          addressFamily?: number,
        ) => void) => {
          if (options?.all) callback(null, [{ address: pinnedIp, family }]);
          else callback(null, pinnedIp, family);
        }) as never,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          const contentType = response.headers['content-type'];
          resolve(new Response(Buffer.concat(chunks), {
            status: response.statusCode ?? 502,
            ...(contentType ? { headers: { 'content-type': String(contentType) } } : {}),
          }));
        });
        response.on('error', reject);
      },
    );
    request.on('error', reject);
    if (init.signal) {
      if (init.signal.aborted) request.destroy();
      else init.signal.addEventListener('abort', () => request.destroy(), { once: true });
    }
    request.end(body);
  });
}
