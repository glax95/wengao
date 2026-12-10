import { NextResponse, type NextRequest } from 'next/server';
import { SESSION_COOKIE, newOwnerId, signOwnerId, verifyOwnerId } from '@/lib/auth/token';

/**
 * 边缘中间件：给每个浏览器发一个签名的匿名作者编号，并做粗粒度门禁。
 *
 * 铁律：
 * 1. 中间件只判断「有没有会话」，能不能看某条数据必须由服务端再校验一次 ownerId，
 *    绝不因为中间件放行就跳过数据层隔离。
 * 2. 运行在 Edge Runtime，不连数据库、不读业务数据；只签发与校验编号。
 */

const PROTECTED_PREFIXES = ['/studio'];
const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const MAX_API_BODY = 2 * 1024 * 1024;

/**
 * 生成一次性 nonce 并同时写入请求头与响应头。
 * Next.js 在 SSR 时只读请求里的 CSP，自动给框架脚本打上 nonce；
 * 浏览器只认响应里的 CSP。两边必须是同一个值。
 */
function buildCsp(): { nonce: string; header: string } {
  const nonce = btoa(crypto.randomUUID());
  const isDev = process.env.NODE_ENV !== 'production';
  const header = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ''}`,
    // 界面大量使用 React inline style；style-src 暂保留 unsafe-inline（登记技术债）。
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self' https:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
  return { nonce, header };
}

/** 同源校验：只拦浏览器带 Origin 的跨站写请求；命令行/服务端调用没有 Origin 时按既有鉴权处理。 */
function isSameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    const from = new URL(origin);
    // 只信浏览器/代理设定的 Host（JS 无法改写）或 Next 解析出的 host；
    // X-Forwarded-Host 是客户端可伪造的普通请求头，绝不参与判断。
    // 若将来反向代理把 Host 改写成内部地址，需在可信代理层单独处理同源判定。
    const hosts = [request.headers.get('host'), request.nextUrl.host].filter(Boolean);
    return hosts.includes(from.host);
  } catch {
    return false;
  }
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // API 写请求的通用护栏：跨站 Origin 拒绝，请求体超过 2MB 直接 413。
  // 字段级上限仍在各路由的 Zod schema 里，这里只挡明显滥用。
  if (pathname.startsWith('/api/') && MUTATION_METHODS.has(request.method)) {
    if (!isSameOrigin(request)) {
      return NextResponse.json({ error: '跨站请求已拒绝' }, { status: 403 });
    }
    const length = Number(request.headers.get('content-length') ?? 0);
    if (Number.isFinite(length) && length > MAX_API_BODY) {
      return NextResponse.json({ error: '请求体过大（上限 2MB）' }, { status: 413 });
    }
  }

  const csp = buildCsp();
  request.headers.set('x-nonce', csp.nonce);
  request.headers.set('content-security-policy', csp.header);

  const secret = process.env.SESSION_SECRET;
  const existing = request.cookies.get(SESSION_COOKIE)?.value;
  const verified = existing ? await verifyOwnerId(existing, secret) : null;

  if (!verified && PROTECTED_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    const url = request.nextUrl.clone();
    url.pathname = '/';
    url.searchParams.set('next', pathname);
    const redirect = NextResponse.redirect(url);
    redirect.headers.set('content-security-policy', csp.header);
    return redirect;
  }

  let issuedToken: string | null = null;
  if (!verified) {
    const ownerId = newOwnerId();
    issuedToken = await signOwnerId(ownerId, secret);
    // 改写请求：让本次渲染的服务端组件立刻读到新编号，不用等下一次请求
    request.cookies.set(SESSION_COOKIE, issuedToken);
  }

  // 只创建一个响应对象，同时带上改写后的请求与 cookie。
  // 不能先建 response 写 cookie、最后再 return NextResponse.next({ request })：
  // 那是另一个响应对象，Set-Cookie 会被丢掉。
  const response = NextResponse.next({ request });
  response.headers.set('x-pathname', pathname);
  response.headers.set('content-security-policy', csp.header);

  if (issuedToken) {
    response.cookies.set(SESSION_COOKIE, issuedToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 60 * 60 * 24 * 365,
    });
  }

  return response;
}

export const config = {
  // 排除静态资源与图片优化，避免每个资源请求都过一遍中间件
  matcher: ['/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml).*)'],
};
