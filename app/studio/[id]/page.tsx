import type { Metadata } from 'next';
import Link from 'next/link';
import { requireOwnerId } from '@/lib/auth/session';
import { getBookForExport } from '@/lib/repo/writing';
import { checkChapter, gateSummary } from '@/lib/standard/gates';
import { auditBook } from '@/lib/standard/audit';
import { bookReadiness, projectGaps } from '@/lib/coach/engine';
import { ruleName } from '@/lib/standard/rules';
import { formatHanCount } from '@/lib/format';

export const metadata: Metadata = { title: '概览' };

export default async function ProjectOverviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ownerId = await requireOwnerId();
  const book = await getBookForExport(ownerId, id);
  if (!book) return null;

  const { project, chapters } = book;
  const gaps = projectGaps(project);

  const rows = chapters.map((chapter) => ({
    chapter,
    report: checkChapter({
      claim: chapter.claim,
      body: chapter.body,
      isFirstChapter: chapter.idx === 1,
      frameworkName: project.frameworkName,
    }),
  }));

  const readiness = bookReadiness({
    chapters: rows.map((row) => ({
      claim: row.chapter.claim,
      body: row.chapter.body,
      ready: row.report.ready,
    })),
    project,
  });

  const auditItems = auditBook(project, chapters);
  const auditPass = auditItems.filter((i) => i.pass).length;

  const failing = rows.find((row) => !row.report.ready);
  const next =
    gaps.length > 0
      ? {
          href: `/studio/${project.id}/setup`,
          cta: '去补立项',
          title: '立项还没填完',
          text: gaps[0] ?? '',
        }
      : rows.length === 0
        ? {
            href: `/studio/${project.id}/outline`,
            cta: '去立章纲',
            title: '还没有章节',
            text: '先立 6–12 章。每章一句 30–60 字的结论，再写「删掉这章会缺什么」。',
          }
        : failing
          ? {
              href: `/studio/${project.id}/chapter/${failing.chapter.id}`,
              cta: '去改这一章',
              title: `第 ${failing.chapter.idx} 章还没过门禁`,
              text: gateSummary(failing.report),
            }
          : {
              href: `/studio/${project.id}/audit`,
              cta: '去做审校',
              title: '机械门禁全过',
              text: '接下来是独立审校：八条逐条判定，通过要给证据。',
            };

  // 与交付页同口径：要点也算进总字数。
  const totalHan = rows.reduce((n, row) => n + row.report.hanCount + row.report.claimHan, 0);

  return (
    <div className="workspace" style={{ gridTemplateColumns: 'minmax(0, 1fr) 320px' }}>
      <div style={{ display: 'grid', gap: 20 }}>
        <section className="card" style={{ borderLeft: '3px solid var(--vermilion)' }}>
          <p className="eyebrow">下一步</p>
          <h2 className="serif" style={{ fontSize: 21, marginTop: 8 }}>
            {next.title}
          </h2>
          <p className="small" style={{ color: 'var(--ink-2)', marginTop: 6 }}>
            {next.text}
          </p>
          <div style={{ marginTop: 16, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <Link className="btn btn-vermilion" href={next.href}>
              {next.cta}
            </Link>
            <Link className="btn btn-ghost" href={`/studio/${project.id}/outline`}>
              看章纲
            </Link>
          </div>
        </section>

        <section>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'baseline',
              marginBottom: 10,
            }}
          >
            <h2 className="serif" style={{ fontSize: 18 }}>
              章节
            </h2>
            <span className="tiny muted">
              {rows.length} 章 · {formatHanCount(totalHan)}
            </span>
          </div>

          {rows.length === 0 ? (
            <div className="empty">
              <p className="small muted">还没有章节。章纲页可以从第一章开始。</p>
            </div>
          ) : (
            <div className="gate-list">
              {rows.map(({ chapter, report }) => (
                <Link
                  key={chapter.id}
                  href={`/studio/${project.id}/chapter/${chapter.id}`}
                  className="gate-item"
                  data-level={report.ready ? 'pass' : 'fail'}
                  style={{ alignItems: 'center' }}
                >
                  <span className="gate-mark">{report.ready ? '✓' : '×'}</span>
                  <span className="gate-label">
                    <span className="mono tiny muted" style={{ marginRight: 8 }}>
                      {String(chapter.idx).padStart(2, '0')}
                    </span>
                    {chapter.title || '（未命名）'}
                    <span className="tiny muted" style={{ marginLeft: 10 }}>
                      {chapter.claim ? `${report.claimHan} 字要点` : '无要点'}
                    </span>
                  </span>
                  <span className="gate-detail">{report.ready ? '门禁全过' : `${report.failCount} 项`}</span>
                </Link>
              ))}
            </div>
          )}
        </section>
      </div>

      <aside style={{ display: 'grid', gap: 16 }}>
        <section className="card card-tight">
          <p className="eyebrow">进度</p>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginTop: 8 }}>
            <span className="serif" style={{ fontSize: 32 }}>
              {readiness.score}
            </span>
            <span className="small muted">/ 100 · {readiness.label}</span>
          </div>
          <div
            style={{
              height: 4,
              background: 'var(--paper-sunk)',
              borderRadius: 2,
              marginTop: 10,
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                width: `${readiness.score}%`,
                height: '100%',
                background: readiness.score >= 80 ? 'var(--jade)' : 'var(--vermilion)',
              }}
            />
          </div>
          <p className="hint" style={{ marginTop: 8 }}>
            {readiness.note}
          </p>
        </section>

        <section className="card card-tight">
          <p className="eyebrow">八条现状</p>
          <p className="hint" style={{ marginTop: 6 }}>
            未落库的即时判定，{auditPass} / 8 通过。
          </p>
          <div style={{ display: 'grid', gap: 6, marginTop: 10 }}>
            {auditItems.map((item) => (
              <div key={item.id} style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 12.5 }}>
                <span className={item.pass ? 'jade' : 'vermilion'} aria-hidden="true" style={{ width: 12 }}>
                  {item.pass ? '✓' : '×'}
                </span>
                <span style={{ color: item.pass ? 'var(--ink-2)' : 'var(--ink)' }}>{ruleName(item.id)}</span>
              </div>
            ))}
          </div>
          <Link
            className="btn btn-ghost"
            href={`/studio/${project.id}/audit`}
            style={{ marginTop: 12, width: '100%' }}
          >
            看审校页
          </Link>
        </section>

        <section className="card card-tight">
          <p className="eyebrow">立项缺口</p>
          {gaps.length === 0 ? (
            <p className="small jade" style={{ marginTop: 8 }}>
              七项都填好了。
            </p>
          ) : (
            <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 12.5, color: 'var(--ink-2)' }}>
              {gaps.map((gap) => (
                <li key={gap} style={{ marginBottom: 4 }}>
                  {gap}
                </li>
              ))}
            </ul>
          )}
        </section>

        <Link className="btn btn-ghost" href={`/studio/${project.id}/export`} style={{ width: '100%' }}>
          导出 Markdown 全文
        </Link>
      </aside>
    </div>
  );
}
