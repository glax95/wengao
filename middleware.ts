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

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const secret = process.env.SESSION_SECRET;
  const existing = request.cookies.get(SESSION_COOKIE)?.value;
  const verified = existing ? await verifyOwnerId(existing, secret) : null;

  if (!verified && PROTECTED_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    const url = request.nextUrl.clone();
    url.pathname = '/';
    url.searchParams.set('next', pathname);
    return NextResponse.redirect(url);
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
