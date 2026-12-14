/**
 * P14.2 采访下一问的确定性装配（P14.4 将把生成主体换成真实模型）。
 *
 * 纪律：
 * - 只从 WritingContext 里已有的原话/素材生成候选，不臆造经历；
 * - 每条问题带真实 evidenceRefs（必须能在当前上下文找到来源 id）；
 * - 已问/已跳过的问题不重复；指定方向优先；
 * - 没有足够素材时返回 null，明确承认不足，不伪造「高质量追问」。
 */

import { contextQuestions, type CandidateQuestion } from '@/lib/coach/context-questions';
import type { WritingContext } from '@/lib/agent/writing-context';
import type { InterviewQuestionRow } from '@/lib/db/schema';

export type InterviewGapType =
  | 'personal_experience'
  | 'concrete_case'
  | 'mechanism'
  | 'evidence'
  | 'counterexample'
  | 'boundary'
  | 'causal_chain'
  | 'comparison'
  | 'actionable_detail'
  | 'emotion_or_motivation';

export type EvidenceRef = {
  type: 'message' | 'idea_card' | 'knowledge_source' | 'writing_output';
  id: string;
  excerpt?: string | undefined;
};

export type NextQuestion = {
  questionKey: string;
  text: string;
  gapType: InterviewGapType;
  direction: string;
  evidenceRefs: EvidenceRef[];
  rationale: string;
  dedupeKey: string;
  questionSource: 'rule' | 'ai';
};

const GAP_BY_KIND: Record<string, InterviewGapType> = {
  'missing-experience': 'personal_experience',
  'vague-concept': 'mechanism',
  'unproven-assumption': 'boundary',
  'logic-jump': 'causal_chain',
  conflict: 'counterexample',
};

const GAP_BY_DIRECTION: ReadonlyArray<{ re: RegExp; gap: InterviewGapType; label: string }> = [
  { re: /经历|亲历/, gap: 'personal_experience', label: '经历' },
  { re: /案例|例子|场景/, gap: 'concrete_case', label: '案例' },
  { re: /反例|反方|不同情况/, gap: 'counterexample', label: '反例' },
  { re: /原因|机制/, gap: 'mechanism', label: '机制' },
  { re: /证据|数据|依据|事实/, gap: 'evidence', label: '证据' },
  { re: /边界|条件|例外/, gap: 'boundary', label: '边界' },
  { re: /做法|步骤|行动/, gap: 'actionable_detail', label: '做法' },
  { re: /动机|感受/, gap: 'emotion_or_motivation', label: '动机' },
];

function directionOf(focus: string): { gap: InterviewGapType; label: string } | null {
  for (const item of GAP_BY_DIRECTION) {
    if (item.re.test(focus)) return { gap: item.gap, label: item.label };
  }
  return null;
}

/** 从上下文原文里精确找来源 id；找不到就不给引用，绝不编造。 */
function resolveEvidenceRefs(ctx: WritingContext, refs: string[]): EvidenceRef[] {
  const pools: Array<{ type: EvidenceRef['type']; values: Array<{ value: string; sourceId: string }> }> = [
    { type: 'message', values: ctx.userWords },
    { type: 'idea_card', values: [...ctx.corePoints, ...ctx.confirmedPoints, ...ctx.materials, ...ctx.counterEvidence] },
    { type: 'knowledge_source', values: ctx.personalKnowledge },
  ];
  const out: EvidenceRef[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    for (const pool of pools) {
      const hit = pool.values.find((item) => item.value.includes(ref));
      if (!hit) continue;
      const key = `${pool.type}:${hit.sourceId}`;
      if (seen.has(key)) break;
      seen.add(key);
      out.push({ type: pool.type, id: hit.sourceId, excerpt: ref.slice(0, 120) });
      break;
    }
    if (out.length >= 3) break;
  }
  return out;
}

/** 选下一问：先排除已覆盖的 gapType（含模型问过的），再按候选顺序；全部覆盖时返回 null 承认素材不足。 */
export function nextInterviewQuestion(input: {
  context: WritingContext | null;
  history: InterviewQuestionRow[];
  focusDirection?: string;
}): NextQuestion | null {
  if (!input.context) return null;
  const candidates: CandidateQuestion[] = contextQuestions(input.context, 8);
  if (candidates.length === 0) return null;

  const asked = new Set(input.history.map((q) => q.questionKey));
  // P14.7：模型问过的 gapType 也算已覆盖，规则兜底不能再落回同一角度。
  const coveredGaps = new Set(input.history.map((q) => q.gapType).filter(Boolean));
  const direction = input.focusDirection ? directionOf(input.focusDirection) : null;
  const ordered = direction
    ? [...candidates].sort((a, b) => {
        const aGap = GAP_BY_KIND[a.kind];
        const bGap = GAP_BY_KIND[b.kind];
        return Number(bGap === direction.gap) - Number(aGap === direction.gap);
      })
    : candidates;

  // 先挑既不重复问题、gapType 又未覆盖的候选；都没有时宁可返回 null，也不问回旧角度。
  const candidate = ordered.find((q) => !asked.has(q.dedupeKey) && !coveredGaps.has(GAP_BY_KIND[q.kind] ?? ''))
    ?? ordered.find((q) => !asked.has(`${direction?.label ?? ''}:${q.dedupeKey}`) && !coveredGaps.has(GAP_BY_KIND[q.kind] ?? ''));
  if (!candidate) return null;

  const evidenceRefs = resolveEvidenceRefs(input.context, candidate.contextRefs);
  // 没有可验证来源的问题直接作废：宁可承认素材不足，也不伪造引用。
  if (evidenceRefs.length === 0) return null;
  const gapType = direction?.gap ?? GAP_BY_KIND[candidate.kind] ?? 'mechanism';
  const prefix = direction?.label ?? '';
  return {
    questionKey: prefix ? `${prefix}:${candidate.dedupeKey}` : candidate.dedupeKey,
    text: candidate.text,
    gapType,
    direction: prefix,
    evidenceRefs,
    rationale: candidate.reason,
    dedupeKey: candidate.dedupeKey,
    questionSource: 'rule',
  };
}
