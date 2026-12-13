import Link from 'next/link';
import { EDITORIAL_RULES } from '@/lib/standard/rules';

/** 落地页「硬规则」区：展示八条预置规则与判据，点进去看怎么验。 */
export function LandingRuleCatalog() {
  return (
    <>
      <div className="inst-gate-panel">
        <div className="inst-gate-count">
          <strong>{String(EDITORIAL_RULES.length).padStart(2, '0')}</strong>
          <span className="inst-k">PRESET RULES</span>
          <p>预置起点，可增删启停。通过要给证据。</p>
        </div>
        <div className="inst-gates">
          {EDITORIAL_RULES.map((rule, i) => (
            <div className="inst-gate" key={rule.id}>
              <span className="inst-row-idx">{String(i + 1).padStart(2, '0')}</span>
              <span className="inst-gate-label">{rule.name}</span>
              <span className="inst-gate-threshold">{rule.check}</span>
            </div>
          ))}
        </div>
      </div>
      <p className="inst-caption">
        <Link href="/standards">预置规则的判据与教练提问 →</Link>
      </p>
    </>
  );
}
