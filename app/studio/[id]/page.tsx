import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getBookForExport } from '@/lib/repo/writing';
import { listEnabledRules, listRuleJudgments } from '@/lib/repo/rules';
import { checkChapter, gateSummary } from '@/lib/standard/gates';
import { auditBook } from '@/lib/standard/audit';
import { projectGaps } from '@/lib/coach/engine';
import { ruleName } from '@/lib/standard/rules';
import { formatHanCount } from '@/lib/format';

export const metadata: Metadata = { title: '概览' };

export default async function ProjectOverviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ownerId = await requireOwnerId();
  const book = await getBookForExport(ownerId, id);
  if (!book) notFound();

  const { project, chapters } = book;
  const gaps = projectGaps(project);
  const rules = await listEnabledRules(ownerId, id);
  const judgments = await listRuleJudgments(ownerId, id);

  const rows = chapters.map((chapter) => ({
    chapter,
    report: checkChapter(
      {
        claim: chapter.claim,
        body: chapter.body,
        isFirstChapter: chapter.idx === 1,
        frameworkName: project.frameworkName,
      },
      rules,
    ),
  }));

  const auditItems = auditBook(project, chapters, rules, judgments);
  const auditPass = auditItems.filter((i) => i.pass).length;
  const gatePass = rows.filter((row) => row.report.ready).length;

  const failing = rows.find((row) => !row.report.ready);
  const next = gaps.length > 0
    ? { href: `/studio/${project.id}/setup`, cta: '去补立项 →', title: '立项还没填完', text: gaps[0] ?? '', tone: 'var(--inst-amber)' }
    : rows.length === 0
      ? {
          href: `/studio/${project.id}/outline`,
          cta: '去立章纲 →',
          title: '还没有章节',
          text: '先立 6–12 章。每章一句 30–60 字的结论，再写「删掉这章会缺什么」。',
          tone: 'var(--inst-amber)',
        }
      : rules.length === 0 || rows.every((row) => row.report.total === 0)
        ? {
            href: `/studio/${project.id}/rules`,
            cta: '去选规则 →',
            title: '这本书还没有启用可检测的规则',
            text: '先去规则页选几条，门禁与审校才有判定范围。',
            tone: 'var(--inst-amber)',
          }
        : failing
        ? {
            href: `/studio/${project.id}/chapter/${failing.chapter.id}`,
            cta: '去改这一章 →',
            title: `第 ${failing.chapter.idx} 章还没过门禁`,
            text: gateSummary(failing.report),
            tone: 'var(--inst-coral)',
          }
        : {
            href: `/studio/${project.id}/audit`,
            cta: '去做审校 →',
            title: '机械门禁全过',
            text: `接下来是独立审校：${rules.length} 条启用规则逐条判定，通过要给证据。`,
            tone: 'var(--inst-green)',
          };

  // 与交付页同口径：要点也算进总字数。
  const totalHan = rows.reduce((n, row) => n + row.report.hanCount + row.report.claimHan, 0);

  return (
    <div className="workspace workspace-two">
      <div style={{ display: 'grid', gap: 20 }}>
        <section className="card" style={{ borderLeft: `2px solid ${next.tone}` }}>
          <p className="eyebrow">NEXT ACTION / 下一步</p>
          <h2 style={{ fontSize: 21, marginTop: 8 }}>{next.title}</h2>
          <p className="small" style={{ color: 'var(--inst-dim)', marginTop: 6 }}>
            {next.text}
          </p>
          <div style={{ marginTop: 16, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <Link className="btn btn-primary" href={next.href}>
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
            <h2 style={{ fontSize: 18 }}>章节 / CHAPTERS</h2>
            <span className="tiny muted mono">
              {String(rows.length).padStart(2, '0')} 章 · {formatHanCount(totalHan)}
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
                    <span className="mono tiny" style={{ marginRight: 8, color: 'var(--inst-green)' }}>
                      {String(chapter.idx).padStart(2, '0')}
                    </span>
                    {chapter.title || '（未命名）'}
                    <span className="tiny muted" style={{ marginLeft: 10 }}>
                      {chapter.claim ? `${report.claimHan} 字要点` : '无要点'}
                    </span>
                  </span>
                  <span className="gate-detail">{report.ready ? 'GATES PASS' : `${report.failCount} 项未过`}</span>
                </Link>
              ))}
            </div>
          )}
        </section>
      </div>

      <aside style={{ display: 'grid', gap: 16 }}>
        <section className="card card-tight">
          <p className="eyebrow">OUTPUTS / 多形态创作</p>
          <h2 style={{ fontSize: 18, marginTop: 8 }}>四形态 · 六目的 · 七渠道族</h2>
          <p className="small muted" style={{ marginTop: 6, lineHeight: 1.7 }}>
            同一主题下另建长文、口播、课程或研究文稿，各自冻结 Profile 快照、正文版本与导出。
          </p>
          <Link className="btn btn-primary" href={`/studio/${project.id}/outputs`} style={{ marginTop: 12, width: '100%' }}>
            进入内容作品 →
          </Link>
        </section>

        <section className="card card-tight">
          <p className="eyebrow">GATES / 门禁</p>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginTop: 8 }}>
            <span className="mono" style={{ fontSize: 32, fontWeight: 300, color: 'var(--inst-green)' }}>
              {String(gatePass).padStart(2, '0')}
            </span>
            <span className="small muted">/ {String(rows.length).padStart(2, '0')} 章全过</span>
          </div>
          <div style={{ height: 4, background: 'var(--inst-line)', marginTop: 10 }}>
            <div
              style={{
                width: rows.length === 0 ? '0%' : `${Math.round((gatePass / rows.length) * 100)}%`,
                height: '100%',
                background: gatePass === rows.length && rows.length > 0 ? 'var(--inst-green)' : 'var(--inst-amber)',
              }}
            />
          </div>
          <p className="hint" style={{ marginTop: 8 }}>
            逐章实测，只报过与未过；没有总分。
          </p>
        </section>

        <section className="card card-tight">
          <p className="eyebrow">RULES / 启用规则现状</p>
          <p className="hint" style={{ marginTop: 6 }}>
            未落库的即时判定，{auditPass} / {auditItems.length} 通过。
          </p>
          <div style={{ display: 'grid', gap: 6, marginTop: 10 }}>
            {auditItems.map((item) => (
              <div key={item.id} style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 12.5 }}>
                <span
                  className="mono"
                  aria-hidden="true"
                  style={{ width: 14, color: item.pass ? 'var(--inst-green)' : 'var(--inst-coral)' }}
                >
                  {item.pass ? '✓' : '×'}
                </span>
                <span style={{ color: item.pass ? 'var(--inst-dim)' : 'var(--inst-ink)' }}>
                  {ruleName(item.id, rules)}
                </span>
              </div>
            ))}
          </div>
          <Link
            className="btn btn-ghost"
            href={`/studio/${project.id}/audit`}
            style={{ marginTop: 12, width: '100%' }}
          >
            看审校页 →
          </Link>
        </section>

        <section className="card card-tight">
          <p className="eyebrow">SETUP / 立项缺口</p>
          {gaps.length === 0 ? (
            <p className="small jade" style={{ marginTop: 8 }}>
              □ 七项都填好了。
            </p>
          ) : (
            <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 12.5, color: 'var(--inst-dim)' }}>
              {gaps.map((gap) => (
                <li key={gap} style={{ marginBottom: 4 }}>
                  {gap}
                </li>
              ))}
            </ul>
          )}
        </section>

        <Link className="btn btn-ghost" href={`/studio/${project.id}/export`} style={{ width: '100%' }}>
          导出 Markdown 全文 →
        </Link>
      </aside>
    </div>
  );
}
