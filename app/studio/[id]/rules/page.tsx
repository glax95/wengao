import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getProject } from '@/lib/repo/writing';
import { listProjectRules } from '@/lib/repo/rules';
import {
  createRuleAction,
  deleteRuleAction,
  saveProjectRulesAction,
  updateRuleAction,
} from '@/app/studio/actions';
import { RULE_STAGES, type RuleStage } from '@/lib/standard/rules';
import { BOOK_RULE_ID_PREFIX } from '@/lib/standard/book-rules';

export const metadata: Metadata = { title: '规则' };

const STAGE_LABELS: Record<RuleStage, string> = {
  setup: '立项',
  interview: '访谈',
  outline: '章纲',
  draft: '写作',
  audit: '审校',
};

function StageSelect({ value }: { value: RuleStage }) {
  return (
    <select name="stage" className="input" defaultValue={value}>
      {RULE_STAGES.map((stage) => (
        <option value={stage} key={stage}>
          {STAGE_LABELS[stage]}
        </option>
      ))}
    </select>
  );
}

function RuleRow({
  rule,
  kind,
  showOrigin = false,
}: {
  rule: { uuid: string; name: string; rule: string; check: string; stage: RuleStage; origin: string; enabled: boolean; builtIn: boolean };
  kind: string;
  showOrigin?: boolean;
}) {
  return (
    <label
      className="list-row"
      style={{ alignItems: 'flex-start', cursor: 'pointer', gap: 12 }}
    >
      <input type="hidden" name="ruleIds" value={rule.uuid} />
      <input
        type="checkbox"
        name="enabled"
        value={rule.uuid}
        defaultChecked={rule.enabled}
        style={{ marginTop: 4, width: 16, height: 16, accentColor: 'var(--inst-green)' }}
      />
      <span style={{ display: 'grid', gap: 3 }}>
        <span style={{ fontSize: 14.5, fontWeight: 600 }}>
          {rule.name}
          <span className="tiny muted mono" style={{ marginLeft: 8 }}>
            {kind} · {STAGE_LABELS[rule.stage]}
          </span>
        </span>
        <span className="small muted">{rule.rule}</span>
        <span className="hint">怎么验：{rule.check}</span>
        {showOrigin && <span className="tiny muted mono">来源：{rule.origin}</span>}
      </span>
    </label>
  );
}

export default async function RulesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ownerId = await requireOwnerId();
  const project = await getProject(ownerId, id);
  if (!project) notFound();

  const rules = await listProjectRules(ownerId, id);
  const enabledCount = rules.filter((r) => r.enabled).length;
  const customRules = rules.filter((r) => !r.builtIn);
  const bookRules = rules.filter((r) => r.id.startsWith(BOOK_RULE_ID_PREFIX));
  const coreRules = rules.filter((r) => r.builtIn && !r.id.startsWith(BOOK_RULE_ID_PREFIX));
  const saveRules = saveProjectRulesAction.bind(null, id);
  const createRule = createRuleAction.bind(null, id);

  return (
    <div style={{ padding: '28px 0 80px', maxWidth: 960 }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-end',
          gap: 16,
          flexWrap: 'wrap',
        }}
      >
        <div>
          <p className="eyebrow">规则配置 · RULES</p>
          <h1 className="display-sm" style={{ fontSize: 24, marginTop: 8 }}>
            这本书按哪几条写，你来定。
          </h1>
          <p className="hint" style={{ marginTop: 6, maxWidth: '52em' }}>
            核心规则默认开启，有机械检测；书中规则默认关闭，按书挑选。关闭的规则不参与门禁、朱批和审校；书中规则和自定义规则都不会由工具代判，只记录你写下的证据。
          </p>
        </div>
        <span className="badge">
          {enabledCount} / {rules.length} 已启用
        </span>
      </div>

      <section className="card" style={{ marginTop: 22 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 }}>
          <h2 style={{ fontSize: 17 }}>启用清单</h2>
          <span className="tiny muted mono">SELECT WHICH RULES APPLY</span>
        </div>
        <form action={saveRules} style={{ marginTop: 14, display: 'grid', gap: 8 }}>
          <p className="eyebrow" style={{ marginTop: 4 }}>核心规则 · {coreRules.length} 条</p>
          {coreRules.map((rule) => (
            <RuleRow key={rule.uuid} rule={rule} kind="核心" />
          ))}

          <details style={{ marginTop: 10 }}>
            <summary className="list-row" style={{ cursor: 'pointer', gap: 8 }}>
              <span style={{ fontSize: 14.5, fontWeight: 600 }}>
                书中规则 · {bookRules.length} 条
                <span className="tiny muted mono" style={{ marginLeft: 8 }}>
                  默认关闭 · 来自《写作是门手艺》
                </span>
              </span>
              <span className="tiny muted mono">{bookRules.filter((r) => r.enabled).length} 条已启用</span>
            </summary>
            <div style={{ display: 'grid', gap: 8, paddingTop: 8 }}>
              {bookRules.map((rule) => (
                <RuleRow key={rule.uuid} rule={rule} kind="书中" showOrigin />
              ))}
            </div>
          </details>

          {customRules.length > 0 && (
            <>
              <p className="eyebrow" style={{ marginTop: 10 }}>自定义规则 · {customRules.length} 条</p>
              {customRules.map((rule) => (
                <RuleRow key={rule.uuid} rule={rule} kind="自定义" />
              ))}
            </>
          )}
          <div style={{ marginTop: 8 }}>
            <button type="submit" className="btn btn-primary">
              保存启停
            </button>
          </div>
        </form>
      </section>

      <section className="card" style={{ marginTop: 20 }}>
        <h2 style={{ fontSize: 17 }}>加一条自己的规则</h2>
        <p className="hint" style={{ marginTop: 6 }}>
          写清「要求」和「怎么验」。工具不会替你判通过，审校页会让你逐条写证据。
        </p>
        <form action={createRule} style={{ display: 'grid', gap: 14, marginTop: 16 }}>
          <div className="field">
            <label className="label" htmlFor="new-name">
              规则名
            </label>
            <input id="new-name" name="name" className="input" required maxLength={40} placeholder="例如：每个判断都要落到一次现场观察" />
          </div>
          <div className="field">
            <label className="label" htmlFor="new-rule">
              要求
            </label>
            <textarea id="new-rule" name="rule" className="textarea" required minLength={10} maxLength={600} rows={3} />
          </div>
          <div className="field">
            <label className="label" htmlFor="new-check">
              怎么验
            </label>
            <input id="new-check" name="check" className="input" required maxLength={300} placeholder="例如：每章至少出现一次具体现场，并写清时间和人" />
          </div>
          <div style={{ display: 'grid', gap: 14, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
            <div className="field">
              <label className="label" htmlFor="new-plain">
                一句话解释（可选）
              </label>
              <input id="new-plain" name="plain" className="input" maxLength={200} />
            </div>
            <div className="field">
              <label className="label" htmlFor="new-stage">
                主要用在哪一步
              </label>
              <StageSelect value="draft" />
            </div>
            <div className="field">
              <label className="label" htmlFor="new-ask1">
                教练会问（可选 1）
              </label>
              <input id="new-ask1" name="ask1" className="input" maxLength={200} />
            </div>
            <div className="field">
              <label className="label" htmlFor="new-ask2">
                教练会问（可选 2）
              </label>
              <input id="new-ask2" name="ask2" className="input" maxLength={200} />
            </div>
          </div>
          <div>
            <button type="submit" className="btn btn-primary">
              加入这本书的规则库
            </button>
          </div>
        </form>
      </section>

      <section style={{ marginTop: 28 }}>
        <p className="eyebrow" style={{ marginBottom: 10 }}>
          自定义规则 · EDIT / DELETE
        </p>
        {customRules.length === 0 ? (
          <div className="empty">
            <p className="small muted">还没有自己的规则。上面加一条，它会先默认启用。</p>
          </div>
        ) : (
          <div style={{ display: 'grid', gap: 14 }}>
            {customRules.map((rule) => {
              const update = updateRuleAction.bind(null, rule.uuid);
              const remove = deleteRuleAction.bind(null, rule.uuid, id);
              return (
                <article className="card card-tight" key={rule.uuid}>
                  <form action={update} style={{ display: 'grid', gap: 12 }}>
                    <input type="hidden" name="projectId" value={id} />
                    <div className="field">
                      <label className="label">规则名</label>
                      <input name="name" className="input" defaultValue={rule.name} required maxLength={40} />
                    </div>
                    <div className="field">
                      <label className="label">要求</label>
                      <textarea name="rule" className="textarea" defaultValue={rule.rule} rows={3} required />
                    </div>
                    <div className="field">
                      <label className="label">怎么验</label>
                      <input name="check" className="input" defaultValue={rule.check} required />
                    </div>
                    <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
                      <div className="field">
                        <label className="label">一句话解释</label>
                        <input name="plain" className="input" defaultValue={rule.plain} />
                      </div>
                      <div className="field">
                        <label className="label">用在哪一步</label>
                        <StageSelect value={rule.stage} />
                      </div>
                      <div className="field">
                        <label className="label">教练会问 1</label>
                        <input name="ask1" className="input" defaultValue={rule.ask[0] ?? ''} />
                      </div>
                      <div className="field">
                        <label className="label">教练会问 2</label>
                        <input name="ask2" className="input" defaultValue={rule.ask[1] ?? ''} />
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                      <button type="submit" className="btn btn-ghost">
                        保存修改
                      </button>
                    </div>
                  </form>
                  <form action={remove} style={{ marginTop: 10 }}>
                    <button type="submit" className="btn btn-danger">
                      删除这条自定义规则
                    </button>
                  </form>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
