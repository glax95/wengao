import type { NextConfig } from 'next';

/**
 * 统一安全响应头。
 *
 * CSP 说明：Next.js 的 RSC 数据与启动脚本是内联 <script>，必须放行 'unsafe-inline'，
 * 否则页面能显示但不会水合（输入框、自动保存、朱批面板全部失效）。
 * 开发环境额外放行 'unsafe-eval'，因为 webpack 用 eval 做热更新。
 * 上生产建议改成 nonce 方案（见 Next.js 官方 CSP 文档），不要长期停留在 unsafe-inline。
 */
const isDev = process.env.NODE_ENV !== 'production';
const scriptSrc = ["'self'", "'unsafe-inline'", isDev ? "'unsafe-eval'" : '']
  .filter(Boolean)
  .join(' ');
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
  {
    key: 'Content-Security-Policy',
    value: [
      "default-src 'self'",
      "img-src 'self' data: blob: https:",
      "style-src 'self' 'unsafe-inline'",
      "font-src 'self' data:",
      `script-src ${scriptSrc}`,
      "connect-src 'self' https:",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; '),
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
