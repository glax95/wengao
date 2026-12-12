import 'server-only';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { toolDefinitions, workflowDefinitions } from '@/lib/db/schema';
import type { RuleStage } from '@/lib/standard/rules';
import type { WritingTaskProfile, SnapshotTool } from '@/lib/p11/profile';
import { scopeMatches, ensureRuleCatalog } from './rule-resolver';

/**
 * P11.2 Tool Registry：只读工具定义，按 Profile/阶段/驾驶等级/成本预算选择。
 * 只做定义与选择，不执行工具、不调用模型、不把全部工具描述塞进一次提示词。
 */

export type CostLevel = 'none' | 'low' | 'medium' | 'high';
export type DriveLevelNumber = 0 | 1 | 2 | 3 | 4;

export type ToolDefinitionSeed = {
  toolKey: string;
  version: string;
  displayName: string;
  formScope: string[];
  purposeScope: string[];
  channelScope: string[];
  stageScope: string[];
  minDriveLevel: DriveLevelNumber;
  costLevel: CostLevel;
  usesLlm: boolean;
  hasSideEffect: boolean;
  failureFallback: string;
};

/** 共享确定性工具：不调模型、无副作用，优先选择。 */
const SHARED_TOOLS: ToolDefinitionSeed[] = [
  { toolKey: 'asset-search', version: '1', displayName: '思想资产检索', formScope: [], purposeScope: [], channelScope: [], stageScope: [], minDriveLevel: 0, costLevel: 'none', usesLlm: false, hasSideEffect: false, failureFallback: '无命中时如实说明，不伪造引用' },
  { toolKey: 'personal-knowledge-search', version: '1', displayName: '跨项目个人知识检索', formScope: [], purposeScope: [], channelScope: [], stageScope: [], minDriveLevel: 0, costLevel: 'none', usesLlm: false, hasSideEffect: false, failureFallback: '返回确定性命中与命中方式' },
  { toolKey: 'external-search', version: '1', displayName: '外部/知识源检索', formScope: [], purposeScope: [], channelScope: [], stageScope: [], minDriveLevel: 1, costLevel: 'low', usesLlm: false, hasSideEffect: false, failureFallback: '无外部来源时标记缺依据' },
  { toolKey: 'source-verify', version: '1', displayName: '来源与引用校验', formScope: [], purposeScope: [], channelScope: [], stageScope: [], minDriveLevel: 0, costLevel: 'none', usesLlm: false, hasSideEffect: false, failureFallback: '逐条标注无法核验处' },
  { toolKey: 'relation-conflict-check', version: '1', displayName: '观点关系与冲突检查', formScope: [], purposeScope: [], channelScope: [], stageScope: [], minDriveLevel: 0, costLevel: 'none', usesLlm: false, hasSideEffect: false, failureFallback: '列出冲突点，不静默选一条' },
  { toolKey: 'outline-design', version: '1', displayName: '大纲/结构设计', formScope: [], purposeScope: [], channelScope: [], stageScope: ['outline'], minDriveLevel: 2, costLevel: 'medium', usesLlm: true, hasSideEffect: false, failureFallback: '确定性分组并标记降级' },
  { toolKey: 'content-draft', version: '1', displayName: '内容起草', formScope: [], purposeScope: [], channelScope: [], stageScope: ['draft'], minDriveLevel: 2, costLevel: 'medium', usesLlm: true, hasSideEffect: false, failureFallback: '不落库并说明原因' },
  { toolKey: 'fidelity-check', version: '1', displayName: '忠实度与来源覆盖检查', formScope: [], purposeScope: [], channelScope: [], stageScope: ['audit'], minDriveLevel: 0, costLevel: 'none', usesLlm: false, hasSideEffect: false, failureFallback: '保留缺失项，不放行' },
  { toolKey: 'fact-check', version: '1', displayName: '事实与论据检查', formScope: [], purposeScope: [], channelScope: [], stageScope: ['audit'], minDriveLevel: 0, costLevel: 'none', usesLlm: false, hasSideEffect: false, failureFallback: '无依据标缺依据' },
  { toolKey: 'version-compare-restore', version: '1', displayName: '版本比较与恢复', formScope: [], purposeScope: [], channelScope: [], stageScope: [], minDriveLevel: 1, costLevel: 'none', usesLlm: false, hasSideEffect: true, failureFallback: '不覆盖历史版本' },
  { toolKey: 'output-format', version: '1', displayName: '输出格式化', formScope: [], purposeScope: [], channelScope: [], stageScope: [], minDriveLevel: 0, costLevel: 'none', usesLlm: false, hasSideEffect: false, failureFallback: '逐字保留正文' },
];

/** 四形态专用工具，仅对应形态命中时可选。 */
const FORM_TOOLS: ToolDefinitionSeed[] = [
  { toolKey: 'longform-chapter-plan', version: '1', displayName: '章节规划', formScope: ['long_form'], purposeScope: [], channelScope: [], stageScope: ['outline'], minDriveLevel: 1, costLevel: 'low', usesLlm: false, hasSideEffect: false, failureFallback: '按递进关系确定性排序' },
  { toolKey: 'longform-continuity', version: '1', displayName: '章节连续性检查', formScope: ['long_form'], purposeScope: [], channelScope: [], stageScope: ['audit'], minDriveLevel: 0, costLevel: 'none', usesLlm: false, hasSideEffect: false, failureFallback: '列出断裂处' },
  { toolKey: 'longform-repetition', version: '1', displayName: '重复检查', formScope: ['long_form'], purposeScope: [], channelScope: [], stageScope: ['audit'], minDriveLevel: 0, costLevel: 'none', usesLlm: false, hasSideEffect: false, failureFallback: '列出重复段落' },
  { toolKey: 'spoken-duration-estimate', version: '1', displayName: '时长估算', formScope: ['spoken_script'], purposeScope: [], channelScope: [], stageScope: ['draft', 'audit'], minDriveLevel: 0, costLevel: 'none', usesLlm: false, hasSideEffect: false, failureFallback: '按字数给出可计算区间' },
  { toolKey: 'spoken-rhythm-check', version: '1', displayName: '节奏检查', formScope: ['spoken_script'], purposeScope: [], channelScope: [], stageScope: ['audit'], minDriveLevel: 0, costLevel: 'none', usesLlm: false, hasSideEffect: false, failureFallback: '标出长句与停顿' },
  { toolKey: 'spoken-storyboard', version: '1', displayName: '分镜/画面设计', formScope: ['spoken_script'], purposeScope: [], channelScope: ['short_video', 'long_video_audio'], stageScope: ['draft'], minDriveLevel: 2, costLevel: 'medium', usesLlm: true, hasSideEffect: false, failureFallback: '给出画面建议草稿，需作者确认' },
  { toolKey: 'spoken-cta-check', version: '1', displayName: 'CTA 检查', formScope: ['spoken_script'], purposeScope: ['convert'], channelScope: [], stageScope: ['audit'], minDriveLevel: 0, costLevel: 'none', usesLlm: false, hasSideEffect: false, failureFallback: '缺 CTA 时如实标记' },
  { toolKey: 'course-objective', version: '1', displayName: '学习目标设计', formScope: ['course'], purposeScope: ['teach'], channelScope: [], stageScope: ['outline'], minDriveLevel: 1, costLevel: 'low', usesLlm: false, hasSideEffect: false, failureFallback: '按可观察行为描述' },
  { toolKey: 'course-alignment', version: '1', displayName: '目标—教学—评价对齐', formScope: ['course'], purposeScope: [], channelScope: [], stageScope: ['audit'], minDriveLevel: 0, costLevel: 'none', usesLlm: false, hasSideEffect: false, failureFallback: '列出未对齐处' },
  { toolKey: 'research-matrix', version: '1', displayName: '文献矩阵', formScope: ['research_document'], purposeScope: ['research'], channelScope: [], stageScope: ['outline'], minDriveLevel: 1, costLevel: 'low', usesLlm: false, hasSideEffect: false, failureFallback: '无文献时列缺口' },
  { toolKey: 'research-evidence-quality', version: '1', displayName: '证据质量评估', formScope: ['research_document'], purposeScope: [], channelScope: [], stageScope: ['audit'], minDriveLevel: 0, costLevel: 'none', usesLlm: false, hasSideEffect: false, failureFallback: '逐条标证据等级' },
  { toolKey: 'research-claim-map', version: '1', displayName: '论点—证据映射', formScope: ['research_document'], purposeScope: [], channelScope: [], stageScope: ['audit'], minDriveLevel: 0, costLevel: 'none', usesLlm: false, hasSideEffect: false, failureFallback: '无证据的论点单列' },
];

export const TOOL_SEEDS: ToolDefinitionSeed[] = [...SHARED_TOOLS, ...FORM_TOOLS];

/** 按作者幂等写入工具定义；成本/驾驶约束随定义落库，选择时再按输入过滤。 */
export async function ensureToolCatalog(ownerId: string): Promise<void> {
  await db
    .insert(toolDefinitions)
    .values(
      TOOL_SEEDS.map((tool) => ({
        ownerId,
        toolKey: tool.toolKey,
        version: tool.version,
        displayName: tool.displayName,
        formScope: tool.formScope,
        purposeScope: tool.purposeScope,
        channelScope: tool.channelScope,
        stageScope: tool.stageScope,
        minDriveLevel: tool.minDriveLevel,
        costLevel: tool.costLevel,
        usesLlm: tool.usesLlm,
        hasSideEffect: tool.hasSideEffect,
        inputSchema: {},
        outputSchema: {},
        failureFallback: tool.failureFallback,
      })),
    )
    .onConflictDoNothing();
}

/**
 * 幂等写入作者的全部 P11.2 种子（规则适用范围 + 工具定义 + 工作流）。
 * 由解析 API 首次调用时触发；写入后该作者的快照才冻结真实规则/工具。
 */
export async function ensureP11Catalog(ownerId: string): Promise<void> {
  await ensureRuleCatalog(ownerId);
  await ensureToolCatalog(ownerId);
  await ensureWorkflowCatalog(ownerId);
}

/** 形态到工作流的种子：outputSchemaVersion 来自工作流定义，不写死在快照里。 */
export const WORKFLOW_SEEDS = [
  { workflowKey: 'wf-long_form', formScope: ['long_form'], outputSchemaVersion: 'p11.2:long_form', stageSequence: ['setup', 'interview', 'outline', 'draft', 'audit'] },
  { workflowKey: 'wf-spoken_script', formScope: ['spoken_script'], outputSchemaVersion: 'p11.2:spoken_script', stageSequence: ['setup', 'interview', 'outline', 'draft', 'audit'] },
  { workflowKey: 'wf-course', formScope: ['course'], outputSchemaVersion: 'p11.2:course', stageSequence: ['setup', 'interview', 'outline', 'draft', 'audit'] },
  { workflowKey: 'wf-research_document', formScope: ['research_document'], outputSchemaVersion: 'p11.2:research_document', stageSequence: ['setup', 'interview', 'outline', 'draft', 'audit'] },
] as const;

/** 幂等写入工作流定义。 */
export async function ensureWorkflowCatalog(ownerId: string): Promise<void> {
  await db
    .insert(workflowDefinitions)
    .values(
      WORKFLOW_SEEDS.map((wf) => ({
        ownerId,
        workflowKey: wf.workflowKey,
        version: '1',
        formScope: [...wf.formScope],
        stageSequence: [...wf.stageSequence],
        outputSchemaVersion: wf.outputSchemaVersion,
      })),
    )
    .onConflictDoNothing();
}

const COST_ORDER: Record<CostLevel, number> = { none: 0, low: 1, medium: 2, high: 3 };

export type SelectedTool = {
  toolKey: string;
  version: string;
  reason: string;
  usesLlm: boolean;
};
export type SkippedTool = { toolKey: string; reason: string };
export type ToolResolution = {
  selected: SelectedTool[];
  skipped: SkippedTool[];
  counts: { selected: number; skipped: number };
};

export type SelectToolsInput = {
  ownerId: string;
  profile: WritingTaskProfile;
  stage?: RuleStage;
  driveLevel?: DriveLevelNumber;
  costBudget?: CostLevel;
};

/**
 * 按 Profile 形态/目的/渠道、阶段、驾驶等级下限、成本预算选择工具。
 * 确定性工具（usesLlm=false）排在前面；所有被跳过的工具都给出具体原因。
 */
export async function selectTools(input: SelectToolsInput): Promise<ToolResolution> {
  const { ownerId, profile } = input;
  const stage: RuleStage = input.stage ?? 'draft';
  const driveLevel: DriveLevelNumber = input.driveLevel ?? 2;
  const costBudget: CostLevel = input.costBudget ?? 'medium';
  const rows = await db
    .select()
    .from(toolDefinitions)
    .where(eq(toolDefinitions.ownerId, ownerId));
  if (rows.length === 0) {
    return { selected: [], skipped: [], counts: { selected: 0, skipped: 0 } };
  }
  const purposes = [profile.primaryPurpose, profile.secondaryPurpose].filter(
    (v): v is NonNullable<typeof v> => v !== undefined,
  );
  const selected: SelectedTool[] = [];
  const skipped: SkippedTool[] = [];
  for (const tool of rows) {
    const reasons: string[] = [];
    if (!scopeMatches(tool.formScope, profile.contentForm)) reasons.push('内容形态不适用');
    if (tool.purposeScope.length > 0 && !purposes.some((p) => tool.purposeScope.includes(p))) {
      reasons.push('写作目的不适用');
    }
    if (!scopeMatches(tool.channelScope, profile.channelFamily)) reasons.push('渠道族不适用');
    if (!scopeMatches(tool.stageScope, stage)) reasons.push(`当前阶段 ${stage} 不适用`);
    if (driveLevel < tool.minDriveLevel) reasons.push(`需要驾驶等级 L${tool.minDriveLevel}`);
    if (COST_ORDER[tool.costLevel as CostLevel] > COST_ORDER[costBudget]) {
      reasons.push(`成本 ${tool.costLevel} 超出预算 ${costBudget}`);
    }
    if (reasons.length > 0) {
      skipped.push({ toolKey: tool.toolKey, reason: reasons.join('；') });
      continue;
    }
    selected.push({
      toolKey: tool.toolKey,
      version: tool.version,
      reason: `形态/目的/渠道/阶段命中，驾驶 L${driveLevel}，成本 ${tool.costLevel}${tool.usesLlm ? '（需模型，按阶段单独调用）' : '（确定性工具）'}`,
      usesLlm: tool.usesLlm,
    });
  }
  selected.sort((a, b) => Number(a.usesLlm) - Number(b.usesLlm));
  return { selected, skipped, counts: { selected: selected.length, skipped: skipped.length } };
}

/** 把工具选择压成快照 tools_json 的稳定形状。 */
export function toSnapshotTools(resolution: ToolResolution): SnapshotTool[] {
  return resolution.selected.map((tool) => ({
    id: tool.toolKey,
    version: tool.version,
    reason: tool.reason,
  }));
}
