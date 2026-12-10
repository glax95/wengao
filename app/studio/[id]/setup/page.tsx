import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getProject } from '@/lib/repo/writing';
import { saveProjectAction } from '@/app/studio/actions';
import { ProjectForm } from '@/components/features/ProjectForm';
import { ActionNotice } from '@/components/features/ActionNotice';
import { projectGaps } from '@/lib/coach/engine';
import { modelTypeById, familyById } from '@/lib/standard/taxonomy';

export const metadata: Metadata = { title: '立项' };

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ notice?: string; error?: string }>;
};

export default async function SetupPage({ params, searchParams }: Props) {
  const { id } = await params;
  const { notice, error } = await searchParams;
  const ownerId = await requireOwnerId();
  const project = await getProject(ownerId, id);
  if (!project) notFound();

  const gaps = projectGaps(project);
  const model = project.modelType ? modelTypeById(project.modelType) : undefined;
  const family = model ? familyById(model.family) : undefined;
  const boundAction = saveProjectAction.bind(null, project.id);

  return (
    <div style={{ padding: '28px 0 80px', maxWidth: 860 }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          gap: 16,
          alignItems: 'baseline',
          marginBottom: 20,
        }}
      >
        <div>
          <p className="eyebrow">阶段 02 · 立项</p>
          <h2 className="display-sm" style={{ marginTop: 8, fontSize: 24 }}>
            地基可以改，但要越改越清楚。
          </h2>
        </div>
        <Link className="btn btn-ghost" href={`/studio/${project.id}/outline`}>
          去章纲
        </Link>
      </div>

      <ActionNotice notice={notice} error={error} />

      {gaps.length > 0 ? (
        <div className="coach-next" style={{ marginBottom: 22 }}>
          <strong>还缺 {gaps.length} 项：</strong>
          {gaps.join('；')}
        </div>
      ) : (
        <p className="small jade" style={{ marginBottom: 22 }}>
          七项都填好了。接下来是章纲：每章一句能被反驳的结论。
        </p>
      )}

      {model && family ? (
        <div className="card card-tight" style={{ marginBottom: 22, background: 'var(--inst-panel-2)' }}>
          <p className="eyebrow">当前模型</p>
          <p className="small" style={{ marginTop: 6 }}>
            {family.name} · {model.name}
          </p>
          <p className="hint" style={{ marginTop: 4 }}>
            {model.definition}
          </p>
        </div>
      ) : null}

      <ProjectForm
        action={boundAction}
        returnTo={`/studio/${id}/setup`}
        submitLabel="保存立项"
        initial={{
          title: project.title,
          premise: project.premise,
          reader: project.reader,
          promise: project.promise,
          modelType: project.modelType,
          frameworkName: project.frameworkName,
          frameworkParts: project.frameworkParts,
          boundary: project.boundary,
        }}
      />
    </div>
  );
}
