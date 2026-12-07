import type { Metadata } from 'next';
import Link from 'next/link';
import { createProjectAction } from '@/app/studio/actions';
import { ProjectForm } from '@/components/features/ProjectForm';

export const metadata: Metadata = {
  title: '立项',
  description: '定命题、读者、承诺、模型类型与框架名。',
};

export default function NewProjectPage() {
  return (
    <main className="shell-narrow" style={{ padding: '28px 28px 80px' }}>
      <div className="inst-topbar" style={{ margin: '-28px -28px 24px', padding: '0 12px' }}>
        <span className="inst-topbar-id">WENGAO / NEW PROJECT</span>
        <span className="inst-topbar-status">
          <i className="inst-dot" aria-hidden="true" />
          SETUP · 07 FIELDS
        </span>
      </div>

      <Link href="/studio" className="btn btn-quiet" style={{ paddingLeft: 0 }}>
        ← 我的稿子
      </Link>

      <section className="inst-section-head" style={{ marginTop: 18, marginBottom: 28 }}>
        <span className="inst-k">STAGE 01 / SETUP</span>
        <h2 style={{ fontSize: 26, margin: '10px 0 8px' }}>先把地基定下来。</h2>
        <p>
          这一步不写正文，只回答四件事：这本书解决什么问题、写给谁、读完能做什么、用哪一类模型来讲。填不完也没关系，工作台会一直提醒缺哪一项。
        </p>
      </section>

      <ProjectForm action={createProjectAction} submitLabel="建好，去写第一章 →" />
    </main>
  );
}
