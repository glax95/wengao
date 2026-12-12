import type { DraftTaskSpec } from '@/lib/agent/draft-spec';
import { validateFormBlocks } from '@/lib/p11/output-schemas';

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
  | 'expression'    // 表达质量
  | 'structure'     // P11.3 形态结构（独立于六维，不混入 checks）
  | 'blockTrace';   // P11.3 分块 TRACE（独立于六维，不混入 checks）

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
  /** P11.3 形态结构校验；旧调用方忽略即可 */
  structureChecks: DraftCheck[];
  /** P11.3 逐块 TRACE 校验；AI 块必须有来源或显式 no-source 待确认 */
  blockTraceChecks: DraftCheck[];
};

/** P11.3 传入的输出块形状；仓储行与模型草稿都能满足，不强依赖 DB 类型。 */
export type BlockForTraceCheck = {
  blockType: string;
  content?: string | undefined;
  sourceRefs?: unknown[] | undefined;
  structured?: Record<string, unknown> | undefined;
  createdBy?: string | undefined;
};

/** P11.3 检查选项：按形态校验结构、按块校验 TRACE。不传则完全保持旧行为。 */
export type DraftCheckOptions = {
  form?: string | undefined;
  blocks?: BlockForTraceCheck[] | undefined;
  targetSeconds?: number | undefined;
  wholeTraceIds?: string[] | undefined;
};

const NUMBER_RE = /\d+(?:\.\d+)?\s*(?:%|万|亿|倍|人|次|元|年|月|天)/g;

function isNoSourcePending(block: BlockForTraceCheck): boolean {
  const structured = block.structured ?? {};
  if (structured.noSource === true || structured.trace === 'no-source' || structured.traceStatus === 'no-source-pending') return true;
  return Array.isArray(block.sourceRefs) && block.sourceRefs.includes('no-source');
}

function hasBlockSource(block: BlockForTraceCheck): boolean {
  return Array.isArray(block.sourceRefs) && block.sourceRefs.length > 0;
}

/**
 * P11.3 分块 TRACE 检查（确定性，纯函数）：AI 块逐块给来源或明确 no-source 待确认；
 * 多块只靠整篇一个宽泛 TRACE 不作为合格。返回逐块证据，不合并成总分。
 */
export function checkBlockTrace(
  blocks: BlockForTraceCheck[],
  wholeTraceIds: string[] = [],
): DraftCheck[] {
  const aiBlocks = blocks.filter((b) => b.createdBy === 'ai');
  const checks: DraftCheck[] = aiBlocks.map((block, index) => {
    const hasSource = hasBlockSource(block);
    const noSource = isNoSourcePending(block);
    return {
      dimension: 'blockTrace' as const,
      ok: hasSource || noSource,
      evidence: hasSource
        ? `第 ${index + 1} 个 AI 块带 ${block.sourceRefs?.length ?? 0} 条块级来源`
        : noSource
          ? `第 ${index + 1} 个 AI 块显式标 no-source，待作者确认`
          : `第 ${index + 1} 个 AI 块既无块级 source_refs 也未标 no-source`,
      suggestion: hasSource || noSource ? '' : '补该块来源，或显式标 no-source 待确认；不得用整篇 TRACE 代替',
    };
  });
  const anyPerBlock = aiBlocks.some((b) => hasBlockSource(b) || isNoSourcePending(b));
  if (aiBlocks.length > 1 && wholeTraceIds.length > 0 && !anyPerBlock) {
    checks.push({
      dimension: 'blockTrace',
      ok: false,
      evidence: `共 ${aiBlocks.length} 个 AI 块，但只有整篇一个宽泛 TRACE（${wholeTraceIds.length} 条）`,
      suggestion: '把 TRACE 拆到每块；整篇宽泛 TRACE 不作为合格的分块溯源',
    });
  }
  return checks;
}

/**
 * P11.3 形态结构检查（确定性，纯函数）：按内容形态校验块类型、结构化字段与形态级约束。
 * 无 form 时返回空数组，保持 P9.4 旧调用行为。
 */
export function checkFormStructure(
  form: string | undefined,
  blocks: BlockForTraceCheck[],
  targetSeconds?: number,
): DraftCheck[] {
  if (!form) return [];
  const result = validateFormBlocks(
    form,
    blocks.map((b) => ({ blockType: b.blockType, structured: b.structured ?? {} })),
    targetSeconds,
  );
  return [{
    dimension: 'structure',
    ok: result.ok,
    evidence: result.ok ? `${form} 形态 ${blocks.length} 个输出块结构合法` : result.reason,
    suggestion: result.ok ? '' : '调整块类型或结构化字段后重新校验，不通过不得作为正式正文',
  }];
}

/** 确定性检查：给定原文、解析出的 trace id 列表、任务说明；P11.3 可追加形态与分块选项。 */
export function checkDraft(
  text: string,
  traceIds: string[],
  spec: DraftTaskSpec,
  options?: DraftCheckOptions,
): DraftCheckReport {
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
    structureChecks: checkFormStructure(options?.form, options?.blocks ?? [], options?.targetSeconds),
    blockTraceChecks: checkBlockTrace(options?.blocks ?? [], options?.wholeTraceIds ?? []),
  };
}
