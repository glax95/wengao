import {
  CHANNEL_FAMILIES,
  CONTENT_FORMS,
  PURPOSES,
  blockTypeLabel,
} from '@/lib/p11/taxonomy';

/**
 * P11 分类目录展示：三个维度互不合成一张表，全部由 taxonomy 常量渲染，
 * 与创作表单共用同一份真源。文案依据 docs/P11-PROFILE-CATALOG.md §1。
 */
type CatalogItem = { id: string; label: string; description: string; detail?: string };
type CatalogGroup = { idx: string; title: string; note: string; items: CatalogItem[] };

const GROUPS: CatalogGroup[] = [
  {
    idx: '01',
    title: '内容形态 / 4',
    note: '决定输出结构与可用块类型；四个值互斥。',
    items: CONTENT_FORMS.map((form) => ({
      id: form.id,
      label: form.label,
      description: form.description,
      detail: form.blockTypes.map(blockTypeLabel).join(' / '),
    })),
  },
  {
    idx: '02',
    title: '写作目的 / 6',
    note: '一个主目的 + 可选一个不同次目的；次目的只添加规则，不改主结构。',
    items: PURPOSES.map((purpose) => ({
      id: purpose.id,
      label: purpose.label,
      description: purpose.description,
    })),
  },
  {
    idx: '03',
    title: '渠道族 / 7',
    note: '分发渠道只影响规则与工具选择，不改思想资产；未指定用通用。',
    items: CHANNEL_FAMILIES.map((channel) => ({
      id: channel.id,
      label: channel.label,
      description: channel.description,
    })),
  },
];

/** 作品页顶部的稳定分类目录，让三个维度在配置前就可读。 */
export function ProfileCatalogPanel() {
  return (
    <section className="card card-tight" style={{ padding: 16, display: 'grid', gap: 14 }} aria-labelledby="p11-catalog-title">
      <div>
        <p className="eyebrow">PROFILE CATALOG / 写作任务配置</p>
        <h2 id="p11-catalog-title" style={{ fontSize: 18, marginTop: 6 }}>四形态 · 六目的 · 七渠道族</h2>
        <p className="small muted" style={{ marginTop: 6, lineHeight: 1.7 }}>
          三组是独立维度，在下方「新建作品」中组合成一个 Profile，创建时冻结为不可变快照。
          研究目的仅用于研究文稿；获客转化必须写清价值承诺与行动路径（CTA）。
        </p>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
        {GROUPS.map((group) => (
          <div key={group.idx} style={{ borderTop: '2px solid var(--inst-line)', paddingTop: 10 }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
              <span className="mono tiny" style={{ color: 'var(--inst-green)' }}>{group.idx}</span>
              <strong className="small">{group.title}</strong>
              <span className="tiny muted">{group.items.length} 项</span>
            </div>
            <p className="hint" style={{ marginTop: 4, lineHeight: 1.6 }}>{group.note}</p>
            <ul style={{ listStyle: 'none', margin: '10px 0 0', padding: 0, display: 'grid', gap: 9 }}>
              {group.items.map((item) => (
                <li key={item.id} style={{ borderLeft: '2px solid var(--inst-line)', paddingLeft: 9 }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 7, flexWrap: 'wrap' }}>
                    <strong className="small">{item.label}</strong>
                    <code className="mono tiny muted">{item.id}</code>
                  </div>
                  <p className="tiny muted" style={{ marginTop: 2, lineHeight: 1.6 }}>{item.description}</p>
                  {item.detail ? (
                    <p className="tiny muted" style={{ marginTop: 2, lineHeight: 1.6 }}>块类型：{item.detail}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
