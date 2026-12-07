import type { Metadata } from 'next';
import Link from 'next/link';
import { requireOwnerId } from '@/lib/auth/session';
import { getBookForExport, listAudits } from '@/lib/repo/writing';
import { auditBook, auditSummary } from '@/lib/standard/audit';
import { EDITORIAL_RULES, ruleName } from '@/lib/standard/rules';
import { runAuditFormAction } from '@/app/studio/actions';
import { formatChineseDate } from '@/lib/format';

export const metadata: Metadata = { title: '审校' };

export default async function AuditPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ownerId = await requireOwnerId();
  const book = await getBookForExport(ownerId, id);
  if (!book) return null;

  const { project, chapters } = book;
  const items = auditBook(project, chapters);
  const passCount = items.filter((item) => item.pass).length;
  const history = await listAudits(project.id);
  const runAudit = runAuditFormAction.bind(null, project.id);

  return (
    <div style={{ padding: '28px 0 80px' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-end',
          gap: 16,
          flexWrap: 'wrap',
          marginBottom: 18,
        }}
      >
        <div>
          <p className="eyebrow">阶段 05 · 审校</p>
          <h2 className="display-sm" style={{ marginTop: 8, fontSize: 24 }}>
            八条逐条判，通过要给证据。
          </h2>
          <p className="hint" style={{ marginTop: 6, maxWidth: '46em' }}>
            判定不看作者是谁，也不接受「我觉得还行」。依据不足就算未通过，未通过项照写，不粉饰。
          </p>
        </div>
        <span className={`badge ${passCount === items.length ? 'badge-pass' : 'badge-fail'}`}>
          {passCount === items.length ? '☑' : '□'} {passCount} / {items.length} 通过
        </span>
      </div>

      <div className="card" style={{ marginBottom: 18, borderLeft: '2px solid var(--inst-line)' }}>
        <p className="eyebrow">结论</p>
        <p style={{ fontSize: 18, marginTop: 8, lineHeight: 1.7 }}>
          {auditSummary(items)}
        </p>
        <p className="hint" style={{ marginTop: 6 }}>
          这一页的判定是即时算的，不落库。点下面的按钮才会把这次判定存成一份审校记录。
        </p>
        <div style={{ display: 'flex', gap: 10, marginTop: 14, flexWrap: 'wrap' }}>
          <form action={runAudit}>
            <button type="submit" className="btn btn-primary" disabled={chapters.length === 0}>
              存一份审校记录
            </button>
          </form>
          <Link className="btn btn-ghost" href={`/studio/${project.id}/export`}>
            导出全文
          </Link>
        </div>
        {chapters.length === 0 ? (
          <p className="hint" style={{ marginTop: 8 }}>
            还没有章节，审校只能是「八条全未通过」。
          </p>
        ) : null}
      </div>

      <div style={{ display: 'grid', gap: 12 }}>
        {items.map((item, index) => {
          const rule = EDITORIAL_RULES.find((r) => r.id === item.id);
          return (
            <article key={item.id} className="card" style={{ padding: 18 }}>
              <div style={{ display: 'flex', gap: 12, alignItems: 'baseline', flexWrap: 'wrap' }}>
                <span className="mono tiny muted">{String(index + 1).padStart(2, '0')}</span>
                <span className={`badge ${item.pass ? 'badge-pass' : 'badge-fail'}`}>
                  {item.pass ? '☑ 通过' : '□ 未通过'}
                </span>
                <span style={{ fontSize: 16.5, fontWeight: 600 }}>
                  {ruleName(item.id)}
                </span>
                <span className="tiny muted" style={{ marginLeft: 'auto' }}>
                  {item.id}
                </span>
              </div>
              <p className="small" style={{ marginTop: 10, color: 'var(--inst-dim)' }}>
                <strong style={{ color: 'var(--ink)' }}>证据：</strong>
                {item.evidence}
              </p>
              {rule ? (
                <>
                  <p className="hint" style={{ marginTop: 8 }}>
                    判定依据：{rule.check}
                  </p>
                  <p className="hint" style={{ marginTop: 4 }}>
                    来源：{rule.origin}
                  </p>
                </>
              ) : null}
              {!item.pass && rule ? (
                <div className="coach-next" style={{ marginTop: 12 }}>
                  <strong>先问自己：</strong>
                  {rule.ask[0]}
                </div>
              ) : null}
            </article>
          );
        })}
      </div>

      <section style={{ marginTop: 30 }}>
        <p className="eyebrow" style={{ marginBottom: 10 }}>
          审校记录
        </p>
        {history.length === 0 ? (
          <div className="empty">
            <p className="small muted">还没有存过。每存一次，就是一份可对照的时间点。</p>
          </div>
        ) : (
          <div className="list">
            {history.map((record) => {
              const passed = record.items.filter((item) => item.pass).length;
              return (
                <div className="list-row" key={record.id}>
                  <span className="mono tiny muted" style={{ minWidth: 96 }}>
                    {formatChineseDate(record.createdAt)}
                  </span>
                  <span className={`badge ${passed === record.items.length ? 'badge-pass' : 'badge-warn'}`}>
                    {passed === record.items.length ? '☑' : '□'} {passed} / {record.items.length}
                  </span>
                  <span className="small" style={{ color: 'var(--inst-dim)' }}>
                    {record.summary}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
