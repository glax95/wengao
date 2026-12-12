import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getBookForExport, listInterviews } from '@/lib/repo/writing';
import { listEnabledRules } from '@/lib/repo/rules';
import { materialCoverage, pickInterviewQuestions } from '@/lib/coach/engine';
import { TAG_LABELS, type QuestionTag } from '@/lib/coach/questions';
import { InterviewPanel } from '@/components/features/InterviewPanel';
import { formatChineseDate } from '@/lib/format';

export const metadata: Metadata = { title: '访谈' };

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ seed?: string }>;
};

const REQUIRED_TAGS: QuestionTag[] = [
  'scene',
  'mechanism',
  'evidence',
  'boundary',
  'misconception',
  'action',
  'reader',
  'structure',
];

export default async function InterviewPage({ params, searchParams }: Props) {
  const { id } = await params;
  const { seed: seedParam } = await searchParams;
  const ownerId = await requireOwnerId();
  const book = await getBookForExport(ownerId, id);
  if (!book) notFound();

  const rules = await listEnabledRules(ownerId, id);
  const materials = await listInterviews(ownerId, book.project.id);
  const answeredTags = materials.map((item) => item.tag as QuestionTag);
  const askedTexts = materials.map((item) => item.question);
  const seed = Number.parseInt(seedParam ?? '', 10);
  const safeSeed = Number.isFinite(seed) && seed >= 0 ? seed : materials.length;

  const questions = pickInterviewQuestions({
    answeredTags,
    askedTexts,
    count: 3,
    seed: safeSeed,
  }, rules);

  const coverage = materialCoverage(answeredTags);
  const doneCount = coverage.filter((item) => item.done).length;

  return (
    <div className="workspace workspace-two">
      <div style={{ paddingBottom: 60 }}>
        <p className="eyebrow">阶段 03 · 访谈</p>
        <h2 className="display-sm" style={{ marginTop: 8, fontSize: 24 }}>
          先把素材问出来，再动笔。
        </h2>
        <p className="hint" style={{ marginTop: 6, maxWidth: '46em' }}>
          这一页只提问。你写下的每一句都是素材，不会被改写成段落，也不会出现在书稿里——除非你自己搬过去。
        </p>

        {questions.length === 0 ? (
          <div className="empty" style={{ marginTop: 22 }}>
            <p className="small muted">
              这本书还没有启用会出题的规则。先去规则页选几条，再来问素材。
            </p>
            <Link className="btn btn-ghost" href={`/studio/${book.project.id}/rules`} style={{ marginTop: 12 }}>
              去规则页 →
            </Link>
          </div>
        ) : (
          <div style={{ marginTop: 22 }}>
            <InterviewPanel projectId={book.project.id} questions={questions} />
          </div>
        )}

        <div style={{ display: 'flex', gap: 10, marginTop: 18, flexWrap: 'wrap' }}>
          {questions.length > 0 ? (
            <Link className="btn btn-ghost" href={`/studio/${book.project.id}/interview?seed=${safeSeed + 3}`}>
              换三个问题
            </Link>
          ) : null}
          <Link className="btn btn-ghost" href={`/studio/${book.project.id}/outline`}>
            去章纲
          </Link>
        </div>
      </div>

      <aside style={{ display: 'grid', gap: 16, paddingBottom: 60 }}>
        <section className="card card-tight">
          <p className="eyebrow">素材完整度</p>
          <p className="hint" style={{ marginTop: 6 }}>
            {doneCount} / {REQUIRED_TAGS.length} 类有了素材。缺哪类，写那一章就会空。
          </p>
          <div style={{ display: 'grid', gap: 6, marginTop: 12 }}>
            {coverage.map((item) => (
              <div
                key={item.tag}
                style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 12.5 }}
              >
                <span className={item.done ? 'jade' : 'muted'} aria-hidden="true" style={{ width: 12 }}>
                  {item.done ? '✓' : '·'}
                </span>
                <span style={{ color: item.done ? 'var(--inst-dim)' : 'var(--inst-mute)' }}>
                  {TAG_LABELS[item.tag]}
                </span>
                <span className="mono tiny muted" style={{ marginLeft: 'auto' }}>
                  {item.count}
                </span>
              </div>
            ))}
          </div>
        </section>

        <section className="card card-tight">
          <p className="eyebrow">已收素材</p>
          {materials.length === 0 ? (
            <p className="small muted" style={{ marginTop: 8 }}>
              还没有。先从左边第一个问题开始。
            </p>
          ) : (
            <div style={{ display: 'grid', gap: 10, marginTop: 10 }}>
              {materials.slice(0, 8).map((item) => (
                <div key={item.id} style={{ borderTop: '1px solid var(--rule)', paddingTop: 8 }}>
                  <p className="tiny muted">
                    {TAG_LABELS[item.tag as QuestionTag] ?? item.tag} · {formatChineseDate(item.createdAt)}
                  </p>
                  <p className="small" style={{ marginTop: 4, color: 'var(--ink)' }}>
                    {item.answer.length > 60 ? `${item.answer.slice(0, 60)}…` : item.answer}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="card card-tight" style={{ background: 'var(--inst-panel-2)' }}>
          <p className="eyebrow">为什么先访谈</p>
          <p className="hint" style={{ marginTop: 8 }}>
            证据、边界、误区，都不是想出来的，是回忆出来的。访谈把「你记得的事」先落成文字，写作时才有东西可挑。
          </p>
        </section>
      </aside>
    </div>
  );
}
