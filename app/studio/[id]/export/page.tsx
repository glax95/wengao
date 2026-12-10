import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getBookForExport } from '@/lib/repo/writing';
import { listEnabledRules, listRuleJudgments } from '@/lib/repo/rules';
import { auditBook, auditSummary } from '@/lib/standard/audit';
import { ruleName } from '@/lib/standard/rules';
import { checkChapter } from '@/lib/standard/gates';
import { formatHanCount } from '@/lib/format';

export const metadata: Metadata = { title: '导出' };

export default async function ExportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ownerId = await requireOwnerId();
  const book = await getBookForExport(ownerId, id);
  if (!book) notFound();

  const { project, chapters } = book;
  const rules = await listEnabledRules(ownerId, id);
  const judgments = await listRuleJudgments(ownerId, id);
  const auditItems = auditBook(project, chapters, rules, judgments);
  const passed = auditItems.filter((item) => item.pass).length;
  // 与工作台口径一致：要点也算进总字数，否则两页数字会打架
  const hanCount = chapters.reduce((n, chapter) => {
    const report = checkChapter({ claim: chapter.claim, body: chapter.body }, rules);
    return n + report.hanCount + report.claimHan;
  }, 0);
  const ready = chapters.filter(
    (chapter) =>
      checkChapter(
        {
          claim: chapter.claim,
          body: chapter.body,
          isFirstChapter: chapter.idx === 1,
          frameworkName: project.frameworkName,
        },
        rules,
      ).ready,
  ).length;
  const failing = auditItems.filter((item) => !item.pass);

  return (
    <div style={{ padding: '28px 0 80px', maxWidth: 860 }}>
      <p className="eyebrow">阶段 06 · 交付</p>
      <h2 className="display-sm" style={{ marginTop: 8, fontSize: 24 }}>
        导出之前，先看一眼它现在是什么水平。
      </h2>

      <div className="card" style={{ marginTop: 20 }}>
        <div style={{ display: 'flex', gap: 26, flexWrap: 'wrap' }}>
          <div>
            <p className="tiny muted">章数</p>
            <p className="mono" style={{ fontSize: 26, marginTop: 4 }}>
              {chapters.length}
            </p>
          </div>
          <div>
            <p className="tiny muted">总字数</p>
            <p className="mono" style={{ fontSize: 26, marginTop: 4 }}>
              {formatHanCount(hanCount)}
            </p>
          </div>
          <div>
            <p className="tiny muted">过机械门禁</p>
            <p className="mono" style={{ fontSize: 26, marginTop: 4 }}>
              {ready} / {chapters.length}
            </p>
          </div>
          <div>
            <p className="tiny muted">启用规则通过</p>
            <p className="mono" style={{ fontSize: 26, marginTop: 4 }}>
              {passed} / {auditItems.length}
            </p>
          </div>
        </div>
        <p className="small" style={{ marginTop: 14, color: 'var(--inst-dim)' }}>
          {auditSummary(auditItems, rules)}
        </p>
        {failing.length > 0 ? (
          <ul style={{ margin: '10px 0 0', paddingLeft: 18, fontSize: 12.5, color: 'var(--inst-dim)' }}>
            {failing.map((item) => (
              <li key={item.id} style={{ marginBottom: 4 }}>
                {ruleName(item.id, rules)}：{item.evidence}
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <div style={{ display: 'flex', gap: 12, marginTop: 18, flexWrap: 'wrap' }}>
        <a className="btn btn-primary" href={`/api/export/${project.id}`}>
          下载 Markdown
        </a>
        <Link className="btn btn-ghost" href={`/studio/${project.id}/audit`}>
          回到审校
        </Link>
      </div>

      <div className="card card-tight" style={{ marginTop: 22, background: 'var(--inst-panel-2)' }}>
        <p className="eyebrow">导出里有什么</p>
        <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 12.5, color: 'var(--inst-dim)', lineHeight: 1.9 }}>
          <li>书名、命题、读者、承诺、框架与边界（你自己填的那些）。</li>
          <li>每章：标题、本章要点、删除缺口、门禁实测、正文原文。</li>
          <li>末尾附启用规则的审校结论、规则清单与导出时间。</li>
          <li>没有一句是教练写的——导出只是把你的字排好版。</li>
        </ul>
      </div>
    </div>
  );
}
