import type { Metadata } from 'next';
import Link from 'next/link';
import { createProjectAction } from '@/app/studio/actions';
import { ActionNotice } from '@/components/features/ActionNotice';

export const metadata: Metadata = {
  title: '开始一本新稿子',
  description: '起个工作名就进工作台，命题、读者和框架以后再补。',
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
          START · JUST A NAME
        </span>
      </div>

      <Link href="/studio" className="btn btn-quiet" style={{ paddingLeft: 0 }}>
        ← 我的稿子
      </Link>

      <ActionNotice notice={notice} error={error} />

      <section className="inst-section-head" style={{ marginTop: 18, marginBottom: 24 }}>
        <span className="inst-k">STAGE 00 / START</span>
        <h2 style={{ fontSize: 26, margin: '10px 0 8px' }}>先起个名，剩下的边写边想。</h2>
        <p>
          不用在开题时回答命题、读者、框架和边界。先给稿子一个工作名，进工作台把想法说出来；
          缺的东西以后在「立项」里一项项补。
        </p>
      </section>

      <section className="card" style={{ padding: 22 }}>
        <form action={createProjectAction} style={{ display: 'grid', gap: 16 }}>
          <div className="field">
            <label className="label" htmlFor="title">
              工作名
              <span className="label-note">随便起，随时能改</span>
            </label>
            <input
              id="title"
              name="title"
              className="input"
              defaultValue="未命名稿子"
              maxLength={60}
              required
              autoFocus
            />
          </div>
          <p className="hint">
            默认叫「未命名稿子」也行。AI 会先问你问题，不会让你一上来填七项。
          </p>
          <div>
            <button type="submit" className="btn btn-primary btn-lg">
              开始写起来 →
            </button>
          </div>
        </form>
      </section>

      <p className="small muted" style={{ marginTop: 16 }}>
        想先把地基填清楚？创建后从「立项」进入，完整表单还在。
      </p>
    </main>
  );
}
