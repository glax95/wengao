import type { DraftTaskSpec } from '@/lib/agent/draft-spec';

/**
 * P9.4 起草后六维检查（确定性部分，纯函数，不调模型、不给总分）。
 *
 * TRACE/来源可追溯性与思想忠实度分别评分，绝不合并成一个总分；
 * 高风险事实不自动标真实，建议不自动覆盖原文。模型辅助审查是可选增强，
 * 本模块只给确定性能给出的证据，证据不足时如实说明。
 */

export type CheckDimension =
  | 'fidelity'      // 思想忠实度
  | 'source'        // 来源覆盖
  | 'omission'      // 信息遗漏
  | 'factRisk'      // 事实风险
  | 'logic'         // 逻辑质量
  | 'expression';   // 表达质量

export type DraftCheck = {
  dimension: CheckDimension;
  ok: boolean;
  evidence: string;
  /** 仅建议，不自动覆盖原文 */
  suggestion: string;
};

export type DraftCheckReport = {
  checks: DraftCheck[];
  /** 独立分数，不求和、不给总分 */
  traceScore: { covered: number; total: number };
  fidelityNotes: string[];
};

const NUMBER_RE = /\d+(?:\.\d+)?\s*(?:%|万|亿|倍|人|次|元|年|月|天)/g;

/** 确定性检查：给定原文、解析出的 trace id 列表、任务说明。 */
export function checkDraft(text: string, traceIds: string[], spec: DraftTaskSpec): DraftCheckReport {
  const checks: DraftCheck[] = [];
  const body = text.replace(/TRACE:.*$/m, '').trim();

  // 1) 来源可追溯性（TRACE）：覆盖率独立计，不掺进忠实度。
  const uniqueTrace = [...new Set(traceIds)];
  const expected = spec.allowedSources.map((s) => s.sourceId).filter(Boolean);
  const covered = uniqueTrace.filter((id) => expected.includes(id)).length;
  checks.push({
    dimension: 'source',
    ok: uniqueTrace.length > 0 && covered === uniqueTrace.length,
    evidence: `引用来源 ${covered}/${expected.length}，TRACE 中无效 id ${uniqueTrace.length - covered} 个`,
    suggestion: uniqueTrace.length === 0 ? '补上 TRACE 行，标明每段用了哪条来源' : '核对 TRACE 是否都指向真实来源',
  });

  // 2) 思想忠实度：必保的确认观点是否在正文出现（逐字或去掉标点的近似）。
  const fidelityNotes: string[] = [];
  const missingMust = spec.mustExpress.filter((p) => {
    const key = p.replace(/[，。、；：\s]/g, '').slice(0, 12);
    return key.length > 0 && !body.replace(/[，。、；：\s]/g, '').includes(key);
  });
  if (missingMust.length > 0) fidelityNotes.push(`可能偏离的确认观点：${missingMust.map((m) => m.slice(0, 30)).join('；')}`);
  checks.push({
    dimension: 'fidelity',
    ok: missingMust.length === 0,
    evidence: missingMust.length === 0 ? `必保观点 ${spec.mustExpress.length} 条均可在正文找到` : fidelityNotes.join(' '),
    suggestion: '确认是否遗漏或改写了作者明确表达的观点；只作提示，由作者决定',
  });

  // 3) 信息遗漏：必须保留的原话/经历是否出现。
  const missingPreserve = spec.mustPreserve.filter((p) => {
    const key = p.replace(/[，。、；：\s]/g, '').slice(0, 10);
    return key.length > 0 && !body.replace(/[，。、；：\s]/g, '').includes(key);
  });
  checks.push({
    dimension: 'omission',
    ok: missingPreserve.length === 0,
    evidence: `必保原话 ${spec.mustPreserve.length - missingPreserve.length}/${spec.mustPreserve.length} 出现在正文`,
    suggestion: missingPreserve.length > 0 ? '核对遗漏的经历/证据是否应保留' : '',
  });

  // 4) 事实风险：正文出现数字但没有对应来源，标为待确认（不自动判错、不自动标真实）。
  const numbers = body.match(NUMBER_RE) ?? [];
  const risky = numbers.filter((n) => !spec.mustPreserve.some((p) => p.includes(n)) && !spec.allowedSources.some((s) => s.value.includes(n)));
  checks.push({
    dimension: 'factRisk',
    ok: risky.length === 0,
    evidence: risky.length > 0 ? `无来源数字：${[...new Set(risky)].join('、')}（标为待确认，不自动判错）` : '未发现无来源数字',
    suggestion: risky.length > 0 ? '为这些数字补来源，或请作者确认后再保留' : '',
  });

  // 5) 逻辑质量：确定性只能查因果连接词是否成对出现，深层逻辑交模型审查（此处如实标注）。
  const hasCause = /因为|由于|导致|所以/.test(body);
  checks.push({
    dimension: 'logic',
    ok: true,
    evidence: hasCause ? '检出因果表述；深层逻辑（跳步/因果倒置）需模型或作者审查' : '未检出显式因果表述；深层逻辑未做确定性判断',
    suggestion: '逻辑质量不由本确定性检查给结论，避免误判',
  });

  // 6) 表达质量：套话/重复段落的确定性信号。
  const cliches = ['综上所述', '总而言之', '在当今社会', '众所周知'];
  const hitCliches = cliches.filter((c) => body.includes(c));
  const sentences = body.split(/[。！？]/).map((s) => s.trim()).filter((s) => s.length > 8);
  const dup = sentences.filter((s, i) => sentences.indexOf(s) < i);
  checks.push({
    dimension: 'expression',
    ok: hitCliches.length === 0 && dup.length === 0,
    evidence: hitCliches.length > 0 || dup.length > 0
      ? `套话：${hitCliches.join('、') || '无'}；重复句：${dup.length}`
      : '未检出明显套话与重复句',
    suggestion: hitCliches.length > 0 || dup.length > 0 ? '仅作表达建议，作者可自行取舍' : '',
  });

  return {
    checks,
    traceScore: { covered, total: expected.length },
    fidelityNotes,
  };
}
