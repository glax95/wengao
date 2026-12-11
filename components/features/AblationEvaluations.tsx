import {
  DIMENSION_LABELS,
  SOURCE_LABELS,
  evaluationSourceHint,
  type ViewEvaluation,
} from '@/components/features/ablation-view';

/** P5 四维评价读数：四维独立呈现，不合并总分；AI 意见明确标为 model-opinion。 */
export function AblationEvaluations({ evaluations }: { evaluations: ViewEvaluation[] }) {
  return (
    <div className="ablation-evals">
      <div className="inst-section-head">
        <span className="inst-k">EVALUATION / 四维评价</span>
        <p className="tiny muted">四个维度独立呈现，不合并为总分。AI 意见只作参考，不构成客观实验结论。</p>
      </div>
      <p className="hint eval-source-note">
        来源先分清：模型意见 ≠ 作者评价 ≠ 真实读者数据。平台数据只有你自己补录才会出现，本工具不会自动抓取任何平台数据。
      </p>
      <ul className="eval-source-legend">
        {['ai', 'author', 'platform', 'system'].map((source) => (
          <li key={source}>
            <span className="tiny eval-source-label">{SOURCE_LABELS[source]}</span>
            <span className="tiny muted">{evaluationSourceHint(source)}</span>
          </li>
        ))}
      </ul>
      {evaluations.length === 0 ? (
        <p className="small muted">还没有评价。点「生成四维评价」开始。</p>
      ) : (
        <div className="ablation-eval-grid">
          {evaluations.map((e) => (
            <div className="ablation-eval" key={e.id}>
              <div className="ablation-eval-head">
                <span className="mono">{DIMENSION_LABELS[e.dimension] ?? e.dimension}</span>
                <span className="tiny muted">{SOURCE_LABELS[e.source] ?? e.source}</span>
              </div>
              <p className="small" style={{ whiteSpace: 'pre-wrap' }}>{e.summary}</p>
              {e.evidence.length > 0 && (
                <p className="tiny muted mono">{e.evidence.join(' · ')}</p>
              )}
              {e.opinionFlag && <span className="tiny ablation-opinion">model-opinion · 非客观结论</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
