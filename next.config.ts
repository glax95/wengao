import type { NextConfig } from 'next';

/**
 * 统一安全响应头。
 *
 * CSP 不在这里下发：nonce 必须每请求生成，且同一 nonce 要同时写进请求头让 Next.js
 * 给内联脚本打标记、写进响应头让浏览器校验。实现在 middleware.ts。
 */
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  },
  {
    key: 'Strict-Transport-Security',
    value: 'max-age=63072000; includeSubDomains; preload',
  },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // 外部图片域名必须显式白名单，禁止任意域名代理
  images: {
    remotePatterns: [
      // { protocol: 'https', hostname: 'images.example.com' },
    ],
  },
  async headers() {
    return [{ source: '/(.*)', headers: securityHeaders }];
  },
};

export default nextConfig;
