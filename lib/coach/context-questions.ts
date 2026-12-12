import type { WritingContext, Sourced } from '@/lib/agent/writing-context';

/**
 * P9.1 上下文驱动的候选问题（纯函数，不调模型、不落库）。
 *
 * 纪律：每条候选必须引用 WritingContext 里的具体片段（作者原话 / 思想卡 / 未决问题），
 * 绝不臆造作者经历；只产出「候选」，作者确认后才成为 confirmed 思想对象。
 * 本模块同时作为模型不可用时的确定性降级路径——产出的问题标记为 source='rule'。
 */

export type QuestionKind =
  | 'vague-concept'      // 模糊概念
  | 'unproven-assumption' // 未经证明的假设
  | 'logic-jump'          // 逻辑跳跃
  | 'conflict'            // 观点冲突
  | 'missing-experience'; // 缺少个人经验

export type CandidateQuestion = {
  kind: QuestionKind;
  text: string;
  /** 引用的具体上下文片段（原样摘录，不改写作者原话） */
  contextRefs: string[];
  /** 为什么提出（供追溯与去重） */
  reason: string;
  /** 去重键：同 owner/project 近轮已问过同键则跳过 */
  dedupeKey: string;
};

const VAGUE_WORDS = /所以|其实|总之|本质上|说到底|感觉|似乎|大概|差不多/;
const ASSUMPTION_WORDS = /所有人|大家都|一定会|必然|永远|从来|只要.*就/;
const JUMP_WORDS = /因为.*所以|导致|说明|证明/;

function firstRef(items: Sourced<string>[], predicate: (v: string) => boolean): string | null {
  const hit = items.find((it) => predicate(it.value));
  return hit ? hit.value.slice(0, 80) : null;
}

/** 稳定的去重键：类型 + 引用片段摘要，避免同一问题被反复问。 */
function dedupeKey(kind: QuestionKind, refs: string[]): string {
  return `${kind}:${refs.map((r) => r.slice(0, 24)).join('|')}`;
}

/**
 * 从当前 WritingContext 产出至多 limit 个候选问题（默认 1，最有价值的排在前）。
 * 只引用上下文里的原文片段，不补造任何事实或经历。
 */
export function contextQuestions(ctx: WritingContext, limit = 1): CandidateQuestion[] {
  const out: CandidateQuestion[] = [];
  const points = [...ctx.corePoints, ...ctx.confirmedPoints];
  const words = ctx.userWords;

  // 1) 缺少个人经验：有观点但 experience 类素材为空
  const hasExperience = points.some((p) => /经历|我.*过|当时|有一次/.test(p.value));
  if (points.length > 0 && !hasExperience) {
    const ref = points[0]?.value.slice(0, 80) ?? '';
    if (ref) {
      out.push({
        kind: 'missing-experience',
        text: `你说「${ref}」——这背后有没有一次具体的亲身经历，能让我们看到它是怎么来的？`,
        contextRefs: [ref],
        reason: '观点缺少个人经验锚点',
        dedupeKey: dedupeKey('missing-experience', [ref]),
      });
    }
  }

  // 2) 模糊概念：观点或原话里出现含糊措辞
  const vague = firstRef(points, (v) => VAGUE_WORDS.test(v))
    ?? firstRef(words, (v) => VAGUE_WORDS.test(v));
  if (vague) {
    out.push({
      kind: 'vague-concept',
      text: `你提到「${vague}」——这里的「所以/其实」具体指什么？能不能换成一个可观察的例子？`,
      contextRefs: [vague],
      reason: '出现含糊措辞，概念未落到可观察实例',
      dedupeKey: dedupeKey('vague-concept', [vague]),
    });
  }

  // 3) 未经证明的假设：绝对化表述
  const assumption = firstRef(points, (v) => ASSUMPTION_WORDS.test(v))
    ?? firstRef(words, (v) => ASSUMPTION_WORDS.test(v));
  if (assumption) {
    out.push({
      kind: 'unproven-assumption',
      text: `你说「${assumption}」——有没有例外情况？什么条件下这句话不成立？`,
      contextRefs: [assumption],
      reason: '绝对化表述缺边界条件',
      dedupeKey: dedupeKey('unproven-assumption', [assumption]),
    });
  }

  // 4) 逻辑跳跃：因果连接词但缺中间步骤
  const jump = firstRef(points, (v) => JUMP_WORDS.test(v) && v.length > 30);
  if (jump) {
    out.push({
      kind: 'logic-jump',
      text: `你写「${jump}」——从原因到结论中间，还缺了哪一步？`,
      contextRefs: [jump],
      reason: '因果表述可能跳过中间论证步骤',
      dedupeKey: dedupeKey('logic-jump', [jump]),
    });
  }

  // 5) 观点冲突：核心观点与反证同时出现
  if (ctx.counterEvidence.length > 0 && points.length > 0) {
    const p = points[0]?.value.slice(0, 60) ?? '';
    const c = ctx.counterEvidence[0]?.value.slice(0, 60) ?? '';
    if (p && c) {
      out.push({
        kind: 'conflict',
        text: `你主张「${p}」，但资料里有「${c}」——你打算怎么回应这个反例？`,
        contextRefs: [p, c],
        reason: '观点与反证并存，尚未处理冲突',
        dedupeKey: dedupeKey('conflict', [p, c]),
      });
    }
  }

  // 去重：同 kind+引用片段只保留第一条
  const seen = new Set<string>();
  const unique = out.filter((q) => {
    if (seen.has(q.dedupeKey)) return false;
    seen.add(q.dedupeKey);
    return true;
  });
  return unique.slice(0, Math.max(1, limit));
}
