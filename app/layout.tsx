import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Header } from '@/components/layout/Header';
import { Footer } from '@/components/layout/Footer';
import { ServiceWorkerRegistrar } from '@/components/features/ServiceWorkerRegistrar';
import './globals.css';

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000';

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: '问稿 · 不代写的写作教练',
    template: '%s | 问稿',
  },
  description:
    '问稿按知一出版硬标准向你提问、质疑、量门禁、做独立审校，但不生成任何一段正文。稿子是你自己写的，所以它是你的。',
  keywords: ['写作教练', '非虚构写作', '出版标准', '方法论写作', 'AI 写作', '不代写'],
  authors: [{ name: '知一编辑部' }],
  openGraph: {
    type: 'website',
    locale: 'zh_CN',
    url: siteUrl,
    siteName: '问稿',
    title: '问稿 · 不代写的写作教练',
    description: '不生成正文，只提问、质疑、量门禁、做审校。稿子由你自己写完。',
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
  themeColor: '#0d1517',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>
        <Header />
        {children}
        <Footer />
        <ServiceWorkerRegistrar />
      </body>
    </html>
  );
}
