import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Header } from '@/components/layout/Header';
import { Footer } from '@/components/layout/Footer';
import { ServiceWorkerRegistrar } from '@/components/features/ServiceWorkerRegistrar';
import { PREFERENCE_BOOTSTRAP } from '@/lib/preferences';
import './globals.css';

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000';

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: '问稿 · AI 原生的思想写作工作台',
    template: '%s | 问稿',
  },
  description:
    '像聊天一样说想法，六个 Agent 协作把零散观点变成文章；随时调 L0–L4 决定 AI 接管多少。无依据不落库、不给总分、核心规则作者签字。',
  keywords: ['写作工作台', '思想写作', 'AI 写作', '非虚构写作', '出版标准', '六角色协作'],
  authors: [{ name: '知一编辑部' }],
  openGraph: {
    type: 'website',
    locale: 'zh_CN',
    url: siteUrl,
    siteName: '问稿',
    title: '问稿 · AI 原生的思想写作工作台',
    description: '说想法→观点→框架→初稿→审校，全流程可溯源，驾驶权始终在你手里。',
  },
  twitter: { card: 'summary_large_image' },
  robots: { index: true, follow: true },
  manifest: '/manifest.webmanifest',
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: 'any' },
      { url: '/icon-192.png', type: 'image/png', sizes: '192x192' },
      { url: '/icon-512.png', type: 'image/png', sizes: '512x512' },
      { url: '/logo.svg', type: 'image/svg+xml' },
    ],
    apple: { url: '/apple-touch-icon.png', type: 'image/png', sizes: '180x180' },
  },
  appleWebApp: { capable: true, title: '问稿', statusBarStyle: 'default' },
};

export const viewport: Viewport = {
  // 七条强制规范第 1 条：关闭双指缩放，放大由设置页字号调节补偿。
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  // 两套主题各自的状态栏颜色，跟随系统偏好（用户手动覆盖在 body 令牌层生效）。
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f4f6f5' },
    { media: '(prefers-color-scheme: dark)', color: '#0d1517' },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        {/* hydration 前同步落主题与字号，避免首屏闪白/闪黑。纯本地，不联网。 */}
        <script dangerouslySetInnerHTML={{ __html: PREFERENCE_BOOTSTRAP }} />
      </head>
      <body>
        <Header />
        {children}
        <Footer />
        <ServiceWorkerRegistrar />
      </body>
    </html>
  );
}
