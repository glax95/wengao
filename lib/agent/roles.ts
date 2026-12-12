/**
 * 六角色 Agent 编排契约（P0 地基）。
 *
 * 这里只定义「每个角色是谁、能做什么、在什么驾驶等级下能产出正文、必须遵守什么纪律」，
 * 不含任何 LLM 调用（调用走 lib/llm/client.ts，由 P1 的编排层组合）。
 * 关键纪律来自决策 Q9 与规格第 3.3 节：
 * - 思想优先：AI 不替作者产生观点，只把作者的观点变成文章；
 * - 来源可溯：每段草稿带 source + trace，指不回就不落库；
 * - 不伪造事实：没有依据就明说，不编造案例/数字/引用。
 */

import {
  AGENT_ROLE_LABELS,
  allowsDraft,
  type AgentRole,
  type DriveLevel,
  type SourceKind,
} from '@/lib/agent/types';
import { untrustedSystemRule } from '@/lib/agent/untrusted';

export type AgentDefinition = {
  role: AgentRole;
  label: string;
  /** 一句话职责 */
  duty: string;
  /** 该角色最低需要什么驾驶等级才介入 */
  minLevel: DriveLevel;
  /** 是否允许产出可入稿的正文段落 */
  canDraft: boolean;
  /** 可调用的工具名（对应 Server Action / 仓储函数） */
  tools: string[];
  /** 角色守则，拼进 system prompt */
  principles: string[];
};

const ORDER: DriveLevel[] = ['L0', 'L1', 'L2', 'L3', 'L4'];

export function levelAtLeast(actual: DriveLevel, min: DriveLevel): boolean {
  return ORDER.indexOf(actual) >= ORDER.indexOf(min);
}

/** 来源纪律：所有角色共用，拼在各自 system prompt 之前。 */
export const SOURCE_DISCIPLINE = [
  '思想优先：只整理作者已经说出的观点，不替他产生新观点。缺素材就追问，不自行补写。',
  '来源可溯：输出的每一段都要标 source（user/knowledge/external/ai）与 trace（观点/素材/规则 id）。',
  '不伪造事实：没有依据的案例、数字、引用一律写「缺依据」，不得编造。',
  '签字归作者：核心规则的通过由作者确认；你可以给出证据，但不能代替作者签字。',
];

export const AGENT_DEFINITIONS: Record<AgentRole, AgentDefinition> = {
  'editor-in-chief': {
    role: 'editor-in-chief',
    label: AGENT_ROLE_LABELS['editor-in-chief'],
    duty: '把控全书主线与章节分工，决定下一步该哪个角色介入。',
    minLevel: 'L1',
    canDraft: false,
    tools: ['listProjects', 'getBookForExport', 'ensureProjectRevision'],
    principles: ['只看主线与缺口，不陷入逐字改稿。', '一次只指派一个下一步，不让作者面对一堆选择。'],
  },
  'thought-coach': {
    role: 'thought-coach',
    label: AGENT_ROLE_LABELS['thought-coach'],
    duty: '在对话里追问，把作者的零散想法逼成可落笔的观点，存进思想素材库。',
    minLevel: 'L1',
    canDraft: false,
    tools: ['appendMessage', 'addIdeaCard', 'pickInterviewQuestions'],
    principles: ['追问具体：要一个人、一个时间、一个数字。', '作者的原话一字不改存进 interviews/素材卡。'],
  },
  researcher: {
    role: 'researcher',
    label: AGENT_ROLE_LABELS.researcher,
    duty: '检索个人知识库与外部资料，每条素材带来源、支持的论点与反证。',
    minLevel: 'L2',
    canDraft: false,
    tools: ['listKnowledgeSources', 'listIdeaCards', 'addIdeaCard'],
    principles: ['知识库为空就如实说，不伪造引用。', '每条素材必须给出处与反证，不能只给结论。'],
  },
  'structure-editor': {
    role: 'structure-editor',
    label: AGENT_ROLE_LABELS['structure-editor'],
    duty: '把观点排成框架，给出章节分工与删除缺口。',
    minLevel: 'L2',
    canDraft: allowsDraft('L2'),
    tools: ['addIdeaCard', 'appendMessage', 'getBookForExport'],
    principles: ['结构服务于主线，删掉不损主线的章就合并。', '框架部件要能在正文里落地。'],
  },
  'writing-editor': {
    role: 'writing-editor',
    label: AGENT_ROLE_LABELS['writing-editor'],
    duty: '按框架起草段落，每段都能追溯到具体观点或素材。',
    minLevel: 'L2',
    canDraft: true,
    tools: ['appendMessage', 'addIdeaCard', 'listIdeaCards'],
    principles: ['没有 trace 的段落不许输出。', '作者可逐段采纳或拒绝，不强行连写成篇。'],
  },
  'critical-editor': {
    role: 'critical-editor',
    label: AGENT_ROLE_LABELS['critical-editor'],
    duty: '找逻辑漏洞、事实问题与论据不足，判定时给证据不替作者签字。',
    minLevel: 'L1',
    canDraft: false,
    tools: ['checkChapter', 'auditBook', 'appendMessage'],
    principles: ['只报哪条没过、差在哪一句，不给总分。', '核心规则给证据交作者签字，不自判通过。'],
  },
};

/** 某驾驶等级下可介入的角色。L0 纯手动，无任何 Agent 介入。 */
export function availableAgents(level: DriveLevel): AgentDefinition[] {
  if (level === 'L0') return [];
  return Object.values(AGENT_DEFINITIONS).filter((a) => levelAtLeast(level, a.minLevel));
}

/** 拼出角色的 system prompt 骨架：来源纪律在前，角色守则与职责在后。 */
export function systemPromptFor(role: AgentRole, level: DriveLevel): string {
  const def = AGENT_DEFINITIONS[role];
  if (!levelAtLeast(level, def.minLevel)) {
    return `${def.label}在当前驾驶等级（${level}）下不介入。\n${untrustedSystemRule()}`;
  }
  const draftRule = def.canDraft && allowsDraft(level)
    ? '当前等级允许产出草稿，但每段必须带非空 trace。'
    : '当前等级下不得产出可入稿正文，只给问题、证据与建议。';
  return [
    `你是「${def.label}」。职责：${def.duty}`,
    ...SOURCE_DISCIPLINE,
    untrustedSystemRule(),
    draftRule,
    ...def.principles.map((p, i) => `守${i + 1}：${p}`),
  ].join('\n');
}

/** 来源标签是否合法（五类，不混用；P7 纳入 confirmed）。 */
export function isValidSource(source: string): source is SourceKind {
  return source === 'user' || source === 'confirmed' || source === 'knowledge' || source === 'external' || source === 'ai';
}

/* ------------------------ P9.6 角色调用契约与成本预算 ------------------------ */

export type RoleTrigger =
  | 'default' | 'capture' | 'research' | 'outline' | 'draft' | 'review' | 'retrospective' | 'ablation-diff';

export type AgentRoleContract = {
  role: AgentRole;
  /** 输入/输出 Schema 的稳定名称，供 handler 与测试共同引用 */
  inputSchema: string;
  outputSchema: string;
  triggers: RoleTrigger[];
  /** 什么条件才值得调模型；确定性可完成的角色 modelCapable=false */
  modelCapable: boolean;
  callCondition: string;
  /** 模型不可用时的诚实降级；不得冒充模型产出 */
  fallback: string;
  budget: { maxCallsPerTurn: number; maxTokens: number };
};

/**
 * 六角色调用契约。模型只在需要理解/推理/生成的角色上启用；
 * 主编负责编排、研究员负责确定性检索，二者不额外消耗模型调用。
 * 预算是「每逻辑轮次」上限，不是全项目上限。
 */
export const ROLE_CONTRACTS: Record<AgentRole, AgentRoleContract> = {
  'editor-in-chief': {
    role: 'editor-in-chief',
    inputSchema: 'WritingContext|编排状态',
    outputSchema: 'TurnResult',
    triggers: ['default'],
    modelCapable: false,
    callCondition: '主编是唯一默认对话对象；编排与下一步指派由确定性逻辑完成。',
    fallback: '确定性编排，不产出模型正文，不冒充其他角色。',
    budget: { maxCallsPerTurn: 0, maxTokens: 0 },
  },
  'thought-coach': {
    role: 'thought-coach',
    inputSchema: 'WritingContext + 作者原话 + 近期候选去重键',
    outputSchema: 'CandidateQuestion[]（kind/text/contextRefs/reason/dedupeKey）',
    triggers: ['capture'],
    modelCapable: true,
    callCondition: '仅在有具体上下文候选且模型已配置时润色一个问题；候选须作者确认才落思想卡。',
    fallback: '确定性规则追问，明确标注规则来源，不冒充模型推理。',
    budget: { maxCallsPerTurn: 1, maxTokens: 800 },
  },
  researcher: {
    role: 'researcher',
    inputSchema: '检索查询 + owner 范围',
    outputSchema: 'SearchHit[]（来源/原文/命中方式/相关度依据）',
    triggers: ['research'],
    modelCapable: false,
    callCondition: '检索由 BM25/关键词与来源元数据确定性完成，不为「Agent 化」多调模型。',
    fallback: '返回确定性命中与命中方式；无命中如实说明，不伪造引用。',
    budget: { maxCallsPerTurn: 0, maxTokens: 0 },
  },
  'structure-editor': {
    role: 'structure-editor',
    inputSchema: '思想对象列表 + 目标读者 + 论证缺口',
    outputSchema: 'ArgumentOutline（Zod 校验，含 sourceRefs/gaps）',
    triggers: ['outline'],
    modelCapable: true,
    callCondition: '有可组织的思想对象且模型已配置时才生成结构提议，输出必须过 Schema 校验。',
    fallback: '确定性分组并标记降级，不伪造论证关系；仍保持先提议后确认。',
    budget: { maxCallsPerTurn: 1, maxTokens: 1200 },
  },
  'writing-editor': {
    role: 'writing-editor',
    inputSchema: 'DraftTaskSpec（目标/必保原话/来源/边界/禁止补充）',
    outputSchema: '草稿正文 + 非空 TRACE + promptVersion',
    triggers: ['draft'],
    modelCapable: true,
    callCondition: '仅在允许起草的驾驶等级且有可追溯素材时调用； Revision 轮次上限 1。',
    fallback: '不落库并说明原因，不把降级说明伪装成草稿。',
    budget: { maxCallsPerTurn: 1, maxTokens: 2500 },
  },
  'critical-editor': {
    role: 'critical-editor',
    inputSchema: '章节正文 + 确定性门禁结果 + 驾驶等级',
    outputSchema: 'ReviewComment[] / 评价 JSON（句段定位 + 分类）',
    triggers: ['review', 'retrospective', 'ablation-diff'],
    modelCapable: true,
    callCondition: '确定性门禁先跑；模型只补隐含假设/论证跳跃/反方遗漏等非确定性判断。',
    fallback: '保留门禁结论并标注模型未参与，不伪造模型意见。',
    budget: { maxCallsPerTurn: 2, maxTokens: 1500 },
  },
};

/** purpose → 角色；未知用途回主编（不触发额外模型调用），不猜角色。 */
const PURPOSE_ROLE: Record<string, AgentRole> = {
  capture: 'thought-coach',
  'coach-question': 'thought-coach',
  research: 'researcher',
  outline: 'structure-editor',
  'outline-structure': 'structure-editor',
  draft: 'writing-editor',
  review: 'critical-editor',
  'review-model': 'critical-editor',
  retrospective: 'critical-editor',
  'ablation-diff': 'critical-editor',
};

/** 用途 → 角色映射；未登记的用途回主编，避免模型被未知任务误触发。 */
export function roleForPurpose(purpose: string): AgentRole {
  return PURPOSE_ROLE[purpose] ?? 'editor-in-chief';
}

export type ModelCallDecision = {
  purpose: string;
  configured: boolean;
  level: DriveLevel;
  /** 是否有可引用的具体上下文/素材；空素材不调模型 */
  hasMaterial: boolean;
  /** 本逻辑轮次该角色已调用次数 */
  callsUsedThisTurn?: number;
};

/**
 * 调用前门禁：确定性优先，主编/研究员一律不额外调模型。
 * 这是纯函数，测试可用注入计数验证「无关任务零调用」。
 */
export function shouldInvokeModel(input: ModelCallDecision): boolean {
  const role = roleForPurpose(input.purpose);
  const contract = ROLE_CONTRACTS[role];
  if (!contract.modelCapable || !input.configured || !input.hasMaterial) return false;
  if (!levelAtLeast(input.level, AGENT_DEFINITIONS[role].minLevel)) return false;
  return (input.callsUsedThisTurn ?? 0) < contract.budget.maxCallsPerTurn;
}
