import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getBookForExport, listAudits } from '@/lib/repo/writing';
import { listEnabledRules, listRuleJudgments } from '@/lib/repo/rules';
import { auditBook, auditSummary } from '@/lib/standard/audit';
import { isCustomRule, ruleName } from '@/lib/standard/rules';
import { runAuditFormAction, saveRuleJudgmentAction } from '@/app/studio/actions';
import { ActionNotice } from '@/components/features/ActionNotice';
import { formatChineseDate } from '@/lib/format';

export const metadata: Metadata = { title: '审校' };

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ notice?: string; error?: string }>;
};

export default async function AuditPage({ params, searchParams }: Props) {
  const { id } = await params;
  const { notice, error } = await searchParams;
  const ownerId = await requireOwnerId();
  const book = await getBookForExport(ownerId, id);
  if (!book) notFound();

  const { project, chapters } = book;
  const rules = await listEnabledRules(ownerId, id);
  const judgments = await listRuleJudgments(ownerId, id);
  const items = auditBook(project, chapters, rules, judgments);
  const passCount = items.filter((item) => item.pass).length;
  const history = await listAudits(project.id);
  const runAudit = runAuditFormAction.bind(null, project.id);
  const customRules = rules.filter(isCustomRule);

  return (
    <div style={{ padding: '28px 0 80px' }}>
      <ActionNotice notice={notice} error={error} />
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
            按启用的规则逐条判，通过要给证据。
          </h2>
          <p className="hint" style={{ marginTop: 6, maxWidth: '46em' }}>
            判定不看作者是谁，也不接受「我觉得还行」。依据不足就算未通过，未通过项照写，不粉饰。要改判定范围，去规则页增删或开关。
          </p>
        </div>
        <span className={`badge ${items.length > 0 && passCount === items.length ? 'badge-pass' : 'badge-fail'}`}>
          {items.length > 0 && passCount === items.length ? '☑' : '□'} {passCount} / {items.length} 通过
        </span>
      </div>

      <div className="card" style={{ marginBottom: 18, borderLeft: '2px solid var(--inst-line)' }}>
        <p className="eyebrow">结论</p>
        <p style={{ fontSize: 18, marginTop: 8, lineHeight: 1.7 }}>
          {auditSummary(items, rules)}
        </p>
        <p className="hint" style={{ marginTop: 6 }}>
          这一页的判定是即时算的，不落库。点下面的按钮才会把这次判定存成一份审校记录。
        </p>
        <div style={{ display: 'flex', gap: 10, marginTop: 14, flexWrap: 'wrap' }}>
          <form action={runAudit}>
            <input type="hidden" name="returnTo" value={`/studio/${project.id}/audit`} />
            <button type="submit" className="btn btn-primary" disabled={chapters.length === 0 || rules.length === 0}>
              存一份审校记录
            </button>
          </form>
          <Link className="btn btn-ghost" href={`/studio/${project.id}/rules`}>
            管理这本书的规则
          </Link>
          <Link className="btn btn-ghost" href={`/studio/${project.id}/export`}>
            导出全文
          </Link>
        </div>
        {chapters.length === 0 || rules.length === 0 ? (
          <p className="hint" style={{ marginTop: 8 }}>
            {chapters.length === 0 ? '还没有章节，所有启用规则都只能判未通过。' : '还没有启用规则，先去规则页选几条。'}
          </p>
        ) : null}
      </div>

      <div style={{ display: 'grid', gap: 12 }}>
        {items.map((item, index) => {
          const rule = rules.find((r) => r.id === item.id);
          return (
            <article key={`${item.id}-${index}`} className="card" style={{ padding: 18 }}>
              <div style={{ display: 'flex', gap: 12, alignItems: 'baseline', flexWrap: 'wrap' }}>
                <span className="mono tiny muted">{String(index + 1).padStart(2, '0')}</span>
                <span className={`badge ${item.pass ? 'badge-pass' : 'badge-fail'}`}>
                  {item.pass ? '☑ 通过' : '□ 未通过'}
                </span>
                <span style={{ fontSize: 16.5, fontWeight: 600 }}>
                  {ruleName(item.id, rules)}
                </span>
                <span className="tiny muted" style={{ marginLeft: 'auto' }}>
                  {rule?.builtIn ? '预置' : '自定义'} · {item.id}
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
              {!item.pass && rule?.ask[0] ? (
                <div className="coach-next" style={{ marginTop: 12 }}>
                  <strong>先问自己：</strong>
                  {rule.ask[0]}
                </div>
              ) : null}
            </article>
          );
        })}
      </div>

      {customRules.length > 0 ? (
        <section className="card" style={{ marginTop: 22 }}>
          <p className="eyebrow">自定义规则 · 你亲自判</p>
          <p className="hint" style={{ marginTop: 6 }}>
            工具不会替你判这些规则。写下通过或不通过，并给出证据；没有证据的一律按未过处理。
          </p>
          <div style={{ display: 'grid', gap: 16, marginTop: 14 }}>
            {customRules.map((rule) => {
              const judgment = judgments.find((j) => j.ruleId === rule.uuid);
              const save = saveRuleJudgmentAction.bind(null, project.id, rule.uuid);
              return (
                <form action={save} key={rule.uuid} style={{ display: 'grid', gap: 8 }}>
                  <input type="hidden" name="returnTo" value={`/studio/${project.id}/audit`} />
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 14.5 }}>{rule.name}</strong>
                    <label className="small" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input type="checkbox" name="pass" defaultChecked={judgment?.pass === true} />
                      判定通过
                    </label>
                  </div>
                  <textarea
                    name="evidence"
                    className="textarea"
                    rows={3}
                    maxLength={1200}
                    defaultValue={judgment?.evidence ?? ''}
                    placeholder="指到具体章节或句子：你凭什么说这条过了？"
                  />
                  <div>
                    <button type="submit" className="btn btn-ghost">
                      保存这条判定
                    </button>
                  </div>
                </form>
              );
            })}
          </div>
        </section>
      ) : null}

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
