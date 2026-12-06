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
    <main className="shell-narrow" style={{ padding: '40px 28px 80px' }}>
      <Link href="/studio" className="tiny muted">
        ← 我的稿子
      </Link>
      <p className="eyebrow" style={{ marginTop: 18 }}>
        开始一本新稿
      </p>
      <h1 className="display-sm" style={{ marginTop: 10 }}>
        先把地基定下来。
      </h1>
      <p className="lede" style={{ marginTop: 12, marginBottom: 32 }}>
        这一步不写正文，只回答四件事：这本书解决什么问题、写给谁、读完能做什么、用哪一类模型来讲。填不完也没关系，工作台会一直提醒缺哪一项。
      </p>

      <ProjectForm action={createProjectAction} submitLabel="建好，去写第一章" />
    </main>
  );
}
