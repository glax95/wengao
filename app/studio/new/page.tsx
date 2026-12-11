import type { Metadata } from 'next';
import Link from 'next/link';
import { ActionNotice } from '@/components/features/ActionNotice';
import { OpeningForm } from '@/components/features/OpeningForm';

export const metadata: Metadata = {
  title: '开始写点什么',
  description: '说说你现在最想写什么，主编接着问你。命题、读者和框架以后再补。',
};

export default async function NewProjectPage({
  searchParams,
}: {
  searchParams: Promise<{ notice?: string; error?: string }>;
}) {
  const { notice, error } = await searchParams;
  return (
    <main className="shell-narrow" style={{ padding: '28px 28px 80px' }}>
      <div className="inst-topbar" style={{ margin: '-28px -28px 24px', padding: '0 12px' }}>
        <span className="inst-topbar-id">WENGAO / NEW PROJECT</span>
        <span className="inst-topbar-status">
          <i className="inst-dot" aria-hidden="true" />
          START · 从一句话开始
        </span>
      </div>

      <Link href="/studio" className="btn btn-quiet" style={{ paddingLeft: 0 }}>
        ← 我的稿子
      </Link>

      <ActionNotice notice={notice} error={error} />

      <section className="inst-section-head" style={{ marginTop: 18, marginBottom: 24 }}>
        <span className="inst-k">START / 构思</span>
        <h1 style={{ fontSize: 30, margin: '10px 0 10px', lineHeight: 1.4 }}>你现在最想写什么？</h1>
        <p>
          一句话、一段经历、一个还没想清楚的主题都行。说出来，主编会接着问你；
          命题、读者和框架以后再补。
        </p>
      </section>

      <OpeningForm />

      <p className="small muted" style={{ marginTop: 16 }}>
        这句会原样进工作台，成为你的第一条对话。想先把地基填清楚？创建后从「更多工具 → 立项」进入，完整表单还在。
      </p>
    </main>
  );
}
