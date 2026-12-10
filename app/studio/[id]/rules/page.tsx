import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ActionNotice } from '@/components/features/ActionNotice';
import { requireOwnerId } from '@/lib/auth/session';
import { getProject } from '@/lib/repo/writing';
import Link from 'next/link';
import { listProjectRules } from '@/lib/repo/rules';
import { listExperiments, listRuleMeta, listRulePreferences } from '@/lib/repo/ablation';
import type { RuleMetaRow } from '@/lib/db/schema';
import {
  createRuleAction,
  deleteRuleAction,
  saveProjectRulesAction,
  saveRuleMetaAction,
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

type RuleHistory = { count: number; preference: string };

function preferenceLabel(value: string): string {
  if (value === 'keep') return '留下';
  if (value === 'drop') return '去掉';
  if (value === 'undecided') return '未决定';
  return '待验证';
}

function RuleRow({
  rule,
  kind,
  showOrigin = false,
  history,
  meta,
}: {
  rule: { uuid: string; name: string; rule: string; check: string; stage: RuleStage; origin: string; enabled: boolean; builtIn: boolean };
  kind: string;
  showOrigin?: boolean;
  history?: RuleHistory | undefined;
  meta?: RuleMetaRow | undefined;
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
        {history && history.count > 0 && (
          <span className="tiny muted mono">
            消融实验 {history.count} 次 · 当前偏好 {preferenceLabel(history.preference)} · 结论待验证
          </span>
        )}
        {meta && (meta.scene || meta.expected || meta.sideEffect || meta.priority > 0) && (
          <span className="tiny muted">
            场景 {meta.scene || '未填'} · 预期 {meta.expected || '未填'} · 副作用 {meta.sideEffect || '未填'} · 优先级 {meta.priority}
          </span>
        )}
      </span>
    </label>
  );
}

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ notice?: string; error?: string }>;
};

export default async function RulesPage({ params, searchParams }: Props) {
  const { id } = await params;
  const { notice, error } = await searchParams;
  const ownerId = await requireOwnerId();
  const project = await getProject(ownerId, id);
  if (!project) notFound();

  const rules = await listProjectRules(ownerId, id);
  // P5：规则页「历史实验」入口。新作者无实验表数据时显示 0，不报错。
  const [experiments, preferences, metas] = await Promise.all([
    listExperiments(ownerId, id).catch(() => []),
    listRulePreferences(ownerId, id).catch(() => []),
    listRuleMeta(ownerId).catch(() => []),
  ]);
  const historyByRule = new Map<string, RuleHistory>();
  for (const exp of experiments) {
    const item = historyByRule.get(exp.ruleId) ?? { count: 0, preference: 'undecided' };
    item.count += 1;
    historyByRule.set(exp.ruleId, item);
  }
  for (const pref of preferences) {
    const item = historyByRule.get(pref.ruleId) ?? { count: 0, preference: pref.preference };
    item.preference = pref.preference;
    historyByRule.set(pref.ruleId, item);
  }
  const metaByRule = new Map(metas.map((meta) => [meta.ruleId, meta]));
  const enabledCount = rules.filter((r) => r.enabled).length;
  const customRules = rules.filter((r) => !r.builtIn);
  const bookRules = rules.filter((r) => r.id.startsWith(BOOK_RULE_ID_PREFIX));
  const coreRules = rules.filter((r) => r.builtIn && !r.id.startsWith(BOOK_RULE_ID_PREFIX));
  const saveRules = saveProjectRulesAction.bind(null, id);
  const createRule = createRuleAction.bind(null, id);

  return (
    <div style={{ padding: '28px 0 80px', maxWidth: 960 }}>
      <ActionNotice notice={notice} error={error} />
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
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
          <div>
            <h2 style={{ fontSize: 17 }}>规则消融实验</h2>
            <p className="tiny muted" style={{ marginTop: 4 }}>
              一条规则是不是真的适合你，做一次对照就知道。原稿不改，实验版独立保存。已做过 {experiments.length} 次。
            </p>
          </div>
          <Link href={`/studio/${id}/ablation`} className="btn btn-quiet">进入实验</Link>
        </div>
      </section>

      <section className="card" style={{ marginTop: 22 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 }}>
          <h2 style={{ fontSize: 17 }}>启用清单</h2>
          <span className="tiny muted mono">SELECT WHICH RULES APPLY</span>
        </div>
        <form action={saveRules} style={{ marginTop: 14, display: 'grid', gap: 8 }}>
          <input type="hidden" name="returnTo" value={`/studio/${id}/rules`} />
          <p className="eyebrow" style={{ marginTop: 4 }}>核心规则 · {coreRules.length} 条</p>
          {coreRules.map((rule) => (
            <RuleRow
              key={rule.uuid}
              rule={rule}
              kind="核心"
              history={historyByRule.get(rule.uuid)}
              meta={metaByRule.get(rule.uuid)}
            />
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
                <RuleRow
                  key={rule.uuid}
                  rule={rule}
                  kind="书中"
                  showOrigin
                  history={historyByRule.get(rule.uuid)}
                  meta={metaByRule.get(rule.uuid)}
                />
              ))}
            </div>
          </details>

          {customRules.length > 0 && (
            <>
              <p className="eyebrow" style={{ marginTop: 10 }}>自定义规则 · {customRules.length} 条</p>
              {customRules.map((rule) => (
                <RuleRow
                  key={rule.uuid}
                  rule={rule}
                  kind="自定义"
                  history={historyByRule.get(rule.uuid)}
                  meta={metaByRule.get(rule.uuid)}
                />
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
          <input type="hidden" name="returnTo" value={`/studio/${id}/rules`} />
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

      <section className="card" style={{ marginTop: 20 }}>
        <h2 style={{ fontSize: 17 }}>规则补充信息</h2>
        <p className="hint" style={{ marginTop: 6 }}>
          给每条规则写清适用文章、场景、预期效果、潜在副作用和优先级。这些是你自己的判断，工具不替你判通过。
        </p>
        <div style={{ display: 'grid', gap: 8, marginTop: 14 }}>
          {rules.map((rule) => {
            const current = metaByRule.get(rule.uuid);
            const saveMeta = saveRuleMetaAction.bind(null, id, rule.uuid);
            const history = historyByRule.get(rule.uuid);
            return (
              <details key={rule.uuid} className="card card-tight">
                <summary className="list-row" style={{ cursor: 'pointer', gap: 8 }}>
                  <span style={{ fontSize: 14, fontWeight: 600 }}>{rule.name}</span>
                  <span className="tiny muted mono">
                    {current ? '已填写' : '未填写'}
                    {history && history.count > 0 ? ` · 实验 ${history.count} 次` : ''}
                  </span>
                </summary>
                <form action={saveMeta} style={{ display: 'grid', gap: 12, paddingTop: 12 }}>
                  <input type="hidden" name="returnTo" value={`/studio/${id}/rules`} />
                  <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
                    <div className="field">
                      <label className="label">适用文章类型</label>
                      <input name="articleType" className="input" defaultValue={current?.articleType ?? ''} maxLength={80} placeholder="公众号 / 书稿 / 演讲" />
                    </div>
                    <div className="field">
                      <label className="label">适用场景</label>
                      <input name="scene" className="input" defaultValue={current?.scene ?? ''} maxLength={400} placeholder="什么情况下用这条" />
                    </div>
                    <div className="field">
                      <label className="label">预期效果</label>
                      <input name="expected" className="input" defaultValue={current?.expected ?? ''} maxLength={400} />
                    </div>
                    <div className="field">
                      <label className="label">潜在副作用</label>
                      <input name="sideEffect" className="input" defaultValue={current?.sideEffect ?? ''} maxLength={400} />
                    </div>
                    <div className="field">
                      <label className="label">优先级（0–9）</label>
                      <input name="priority" className="input" type="number" min={0} max={9} defaultValue={current?.priority ?? 0} />
                    </div>
                  </div>
                  <div>
                    <button type="submit" className="btn btn-quiet">保存补充信息</button>
                  </div>
                </form>
              </details>
            );
          })}
        </div>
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
                    <input type="hidden" name="returnTo" value={`/studio/${id}/rules`} />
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
                    <input type="hidden" name="returnTo" value={`/studio/${id}/rules`} />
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
