import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getBookForExport, getLatestOutlineProposal, normalizeOutlineChapters } from '@/lib/repo/writing';
import { listIdeaCards } from '@/lib/repo/conversation';
import { SOURCE_LABELS } from '@/lib/agent/types';
import {
  addChapterFormAction,
  confirmOutlineAction,
  deleteChapterAction,
  saveOutlineAction,
} from '@/app/studio/actions';
import { ClaimField } from '@/components/features/ClaimField';
import { checkChapter } from '@/lib/standard/gates';
import { listEnabledRules } from '@/lib/repo/rules';
import { ActionNotice } from '@/components/features/ActionNotice';

export const metadata: Metadata = { title: '章纲' };

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ notice?: string; error?: string }>;
};

export default async function OutlinePage({ params, searchParams }: Props) {
  const { id } = await params;
  const { notice, error } = await searchParams;
  const ownerId = await requireOwnerId();
  const book = await getBookForExport(ownerId, id);
  if (!book) notFound();

  const { project, chapters } = book;
  const [rules, proposal, ideaCards] = await Promise.all([
    listEnabledRules(ownerId, id),
    getLatestOutlineProposal(ownerId, id),
    listIdeaCards(ownerId, id),
  ]);
  const proposed = normalizeOutlineChapters(proposal?.chapters);
  const cardsById = new Map(ideaCards.map((card) => [card.id, card]));
  const framework = {
    name: proposal?.frameworkName || project.frameworkName || '',
    parts: proposal?.frameworkParts?.length ? proposal.frameworkParts : project.frameworkParts,
  };
  const confirmProposal = confirmOutlineAction.bind(null, project.id, proposed, framework);
  const saveAll = saveOutlineAction.bind(null, project.id);
  const addOne = addChapterFormAction.bind(null, project.id);

  return (
    <div style={{ padding: '28px 0 80px' }}>
      <ActionNotice notice={notice} error={error} />
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          gap: 16,
          alignItems: 'flex-end',
          flexWrap: 'wrap',
          marginBottom: 18,
        }}
      >
        <div>
          <p className="eyebrow">阶段 04 · 章纲</p>
          <h2 className="display-sm" style={{ marginTop: 8, fontSize: 24 }}>
            每章一句结论，一个删除缺口。
          </h2>
          <p className="hint" style={{ marginTop: 6, maxWidth: '46em' }}>
            写不出「删掉这章会缺什么」，说明这章是可删的。并列的知识点清单不是结构。
          </p>
        </div>
        <span className="badge">{chapters.length} 章</span>
      </div>

      {/* P7：AI 提议只是提议，作者确认前不建正式章节。 */}
      <form action={confirmProposal} style={{ display: 'grid', gap: 10, marginBottom: 22 }}>
        <input type="hidden" name="returnTo" value={`/studio/${project.id}/outline`} />
        <div className="inst-panel" style={{ padding: '12px 14px' }}>
          <span className="inst-k">PROPOSAL / AI 大纲提议</span>
          <p className="small muted" style={{ marginTop: 8 }}>
            以下章节还没有写进稿子。改标题、论点、缺口或章号后点确认，才会一次建成正式章节；每条都标着它来自哪条思想对象。
          </p>
          {proposed.length === 0 ? (
            <p className="small muted" style={{ marginTop: 8 }}>
              还没有可确认的提议。先去工作台让结构编辑排一版大纲。
            </p>
          ) : (
            <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <label className="label" htmlFor="frameworkName">框架名</label>
                <input
                  id="frameworkName"
                  name="frameworkName"
                  className="input"
                  defaultValue={framework.name}
                  maxLength={60}
                  style={{ maxWidth: 200 }}
                />
                <label className="label" htmlFor="frameworkParts">部件（用顿号或逗号分隔）</label>
                <input
                  id="frameworkParts"
                  name="frameworkParts"
                  className="input"
                  defaultValue={framework.parts.join('、')}
                  maxLength={600}
                  style={{ flex: 1, minWidth: 220 }}
                />
              </div>
              {proposed.map((chapter, i) => {
                const card = chapter.sourceRef ? cardsById.get(chapter.sourceRef) : undefined;
                const sourceLabel = card
                  ? SOURCE_LABELS[card.source as keyof typeof SOURCE_LABELS] ?? card.source
                  : '未指向思想对象';
                return (
                  <div key={`${chapter.sourceRef || 'manual'}-${i}`} className="card card-tight" style={{ padding: 12 }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <input
                        name={`idx-${i}`}
                        className="input"
                        type="number"
                        min={1}
                        max={99}
                        defaultValue={chapter.idx}
                        aria-label={`第 ${i + 1} 条提议的章号`}
                        style={{ width: 64 }}
                      />
                      <input
                        name={`title-${i}`}
                        className="input"
                        defaultValue={chapter.title}
                        placeholder="章节标题"
                        maxLength={60}
                        aria-label={`第 ${i + 1} 条提议的标题`}
                        style={{ flex: 1, minWidth: 200 }}
                      />
                      <span className="badge" style={{ fontSize: 10 }}>
                        {sourceLabel}
                      </span>
                    </div>
                    <p className="tiny muted" style={{ marginTop: 6 }}>
                      思想对象：{card ? card.content.slice(0, 60) : chapter.sourceRef || '未标注'}
                    </p>
                    <input
                      name={`claim-${i}`}
                      className="input"
                      defaultValue={chapter.claim}
                      placeholder="本章论点（改过以你为准）"
                      maxLength={300}
                      aria-label={`第 ${i + 1} 条提议的论点`}
                      style={{ marginTop: 8, width: '100%' }}
                    />
                    <input
                      name={`gap-${i}`}
                      className="input"
                      defaultValue={chapter.gap}
                      placeholder="删掉这章会缺什么"
                      maxLength={400}
                      aria-label={`第 ${i + 1} 条提议的缺口`}
                      style={{ marginTop: 6, width: '100%' }}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <button type="submit" className="btn btn-primary" disabled={proposed.length === 0}>
            确认大纲并生成章节
          </button>
          <span className="hint">
            确认前不建章；若已写过正文的章不在新大纲里，会阻止确认并提示你先处理，不会静默删除。重复确认只更新对应章。
          </span>
        </div>
      </form>

      {chapters.length === 0 ? (
        <div className="empty" style={{ marginBottom: 20 }}>
          <p style={{ fontSize: 18, fontWeight: 600 }}>
            从第一章开始。
          </p>
          <p className="small muted" style={{ marginTop: 8 }}>
            先只写标题也行，要点可以边写边改。
          </p>
        </div>
      ) : (
        <form action={saveAll} style={{ display: 'grid', gap: 14 }}>
          <input type="hidden" name="returnTo" value={`/studio/${project.id}/outline`} />
          {chapters.map((chapter) => {
            const report = checkChapter({
              claim: chapter.claim,
              body: chapter.body,
              isFirstChapter: chapter.idx === 1,
              frameworkName: project.frameworkName,
            }, rules);
            return (
              <article key={chapter.id} className="card" style={{ padding: 18 }}>
                <div
                  style={{
                    display: 'flex',
                    gap: 12,
                    alignItems: 'center',
                    marginBottom: 12,
                    flexWrap: 'wrap',
                  }}
                >
                  <span className="mono tiny muted" style={{ minWidth: 26 }}>
                    {String(chapter.idx).padStart(2, '0')}
                  </span>
                  <input
                    name={`title-${chapter.id}`}
                    className="input"
                    defaultValue={chapter.title}
                    placeholder="这一章讲什么（给结论，不提问）"
                    maxLength={60}
                    aria-label={`第 ${chapter.idx} 章标题`}
                    style={{ flex: 1, minWidth: 240 }}
                  />
                  <span className={`badge ${report.ready ? 'badge-pass' : 'badge-fail'}`}>
                    {report.ready ? '☑ 门禁全过' : `□ ${report.failCount} 项待修`}
                  </span>
                  <Link className="btn btn-quiet" href={`/studio/${project.id}/chapter/${chapter.id}`}>
                    去写 →
                  </Link>
                  <button
                    type="submit"
                    className="btn btn-danger"
                    formAction={deleteChapterAction.bind(null, chapter.id, project.id)}
                    aria-label={`删除第 ${chapter.idx} 章`}
                  >
                    删除
                  </button>
                </div>

                <div style={{ display: 'grid', gap: 12 }}>
                  <div>
                    <span className="label" style={{ marginBottom: 6 }}>
                      本章要点
                      <span className="label-note">30–60 字，一句能被反驳的结论</span>
                    </span>
                    <ClaimField name={`claim-${chapter.id}`} defaultValue={chapter.claim} />
                  </div>
                  <div className="field">
                    <label className="label" htmlFor={`gap-${chapter.id}`}>
                      删掉这章，全书会缺什么
                      <span className="label-note">说不出缺口，它就是可删的</span>
                    </label>
                    <input
                      id={`gap-${chapter.id}`}
                      name={`gap-${chapter.id}`}
                      className="input"
                      defaultValue={chapter.gap}
                      placeholder="例如：没有这一章，读者不知道框架的第三个部件从哪来。"
                      maxLength={400}
                    />
                  </div>
                </div>
              </article>
            );
          })}

          <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
            <button type="submit" className="btn btn-ghost">
              保存章纲
            </button>
            <span className="hint">一次保存全部；没填的不会覆盖已有内容。</span>
          </div>
        </form>
      )}

      <form
        action={addOne}
        style={{ marginTop: 22, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}
      >
        <input type="hidden" name="returnTo" value={`/studio/${project.id}/outline`} />
        <input
          name="title"
          className="input"
          placeholder="新章节标题（可以先空着）"
          maxLength={60}
          style={{ maxWidth: 360 }}
        />
        <button type="submit" className="btn btn-ghost">
          加一章
        </button>
      </form>
    </div>
  );
}
