/**
 * P12.2 选题规则与质量框架：复用现有规则库与阶段适用范围，不建第二套规则。
 * 纯函数不读库；规则版本快照由 topic-analysis repo 落库。
 */
import type { RuleStage } from '@/lib/standard/rules';

/** 需求 §5.2 八维分析框架：是提问维度，不是可相加的分数。 */
export const TOPIC_QUALITY_DIMENSIONS = [
  { id: 'problem', label: '问题意识', question: '这个选题真正要讨论或解决什么问题？' },
  { id: 'audience_value', label: '受众价值', question: '谁会关心？为什么值得他们投入注意力？' },
  { id: 'specificity', label: '具体性', question: '对象、场景、范围是否明确？' },
  { id: 'tension', label: '冲突与张力', question: '是否存在矛盾、反常识、争议或值得探究的现象？' },
  { id: 'unique_angle', label: '独特角度', question: '作者能提供什么个人经验、判断或差异化视角？' },
  { id: 'evidence', label: '证据基础', question: '是否有资料、经历、案例、数据或研究支撑？' },
  { id: 'extension', label: '延展空间', question: '是否能支撑目标内容的深度和体量？' },
  { id: 'task_fit', label: '任务适配', question: '适合哪些内容形态、目的和分发渠道？' },
] as const;

export type TopicQualityDimension = (typeof TOPIC_QUALITY_DIMENSIONS)[number]['id'];

/** 选题阶段 → 复用现有规则 id（DEC-05：扩写 claim/evidence，不新增重复规则正文）。 */
export const TOPIC_STAGE_RULES: Record<'discovery' | 'evaluation' | 'development', RuleStage[]> = {
  discovery: ['topic_discovery', 'research'],
  evaluation: ['topic_evaluation', 'research'],
  development: ['topic_development', 'research'],
};

/**
 * 选题阶段适用的规则 id 映射：claim 覆盖问题意识/具体性/受众价值，
 * evidence 覆盖证据基础，framework 覆盖延展空间与角度。不复制规则正文。
 */
export const TOPIC_RULE_MAP: Record<string, { dimension: TopicQualityDimension; stage: RuleStage }> = {
  claim: { dimension: 'problem', stage: 'topic_evaluation' },
  evidence: { dimension: 'evidence', stage: 'research' },
  framework: { dimension: 'extension', stage: 'topic_development' },
  boundary: { dimension: 'tension', stage: 'topic_evaluation' },
};

/** 分析输出结构：不给总分，只给优势/缺口/关键问题/角度/建议与规则依据。 */
export type TopicProposal = {
  proposedTitle: string;
  coreQuestion: string;
  coreAngle: string;
  intendedAudience: string;
  valueProposition: string;
  strengths: string[];
  uncertainties: string[];
  keyQuestions: string[];
  angles: string[];
  suggestedProfiles: {
    contentForms: string[];
    purposes: string[];
    channels: string[];
  };
  appliedRuleRefs: { ruleId: string; version: string; contentHash: string; stage: string }[];
};

/** 校验模型返回的提案结构，拒绝夹带总分或空壳结果。 */
export function validateTopicProposal(
  raw: unknown,
  options: { requireCoreQuestion?: boolean } = {},
): { ok: true; proposal: TopicProposal } | { ok: false; reason: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: '提案不是对象' };
  const value = raw as Record<string, unknown>;
  if (typeof value.proposedTitle !== 'string' || !value.proposedTitle.trim()) {
    return { ok: false, reason: '缺少建议标题' };
  }
  // 确定性整理的核心问题本来就可能为空（它正要追问这个问题）；只有模型提案必须给出。
  if (options.requireCoreQuestion !== false && (typeof value.coreQuestion !== 'string' || !value.coreQuestion.trim())) {
    return { ok: false, reason: '缺少核心问题：选题必须落到具体问题上' };
  }
  if ('score' in value || 'totalScore' in value) {
    return { ok: false, reason: '选题不给总分：请逐项写优势与缺口' };
  }
  const stringList = (key: string): string[] =>
    Array.isArray(value[key]) ? (value[key] as unknown[]).filter((v): v is string => typeof v === 'string' && v.trim().length > 0) : [];
  const profiles = value.suggestedProfiles && typeof value.suggestedProfiles === 'object'
    ? value.suggestedProfiles as Record<string, unknown> : {};
  return {
    ok: true,
    proposal: {
      proposedTitle: value.proposedTitle.trim().slice(0, 300),
      coreQuestion: typeof value.coreQuestion === 'string' ? value.coreQuestion.trim().slice(0, 2000) : '',
      coreAngle: typeof value.coreAngle === 'string' ? value.coreAngle.trim().slice(0, 2000) : '',
      intendedAudience: typeof value.intendedAudience === 'string' ? value.intendedAudience.trim().slice(0, 1000) : '',
      valueProposition: typeof value.valueProposition === 'string' ? value.valueProposition.trim().slice(0, 2000) : '',
      strengths: stringList('strengths').slice(0, 10),
      uncertainties: stringList('uncertainties').slice(0, 10),
      keyQuestions: stringList('keyQuestions').slice(0, 5),
      angles: stringList('angles').slice(0, 3),
      suggestedProfiles: {
        contentForms: Array.isArray(profiles.contentForms) ? profiles.contentForms.filter((v): v is string => typeof v === 'string').slice(0, 4) : [],
        purposes: Array.isArray(profiles.purposes) ? profiles.purposes.filter((v): v is string => typeof v === 'string').slice(0, 3) : [],
        channels: Array.isArray(profiles.channels) ? profiles.channels.filter((v): v is string => typeof v === 'string').slice(0, 4) : [],
      },
      appliedRuleRefs: [],
    },
  };
}

/** 单轮追问只问最关键的一个点，避免长问卷。 */
export function nextQuestion(uncertainties: string[], asked: string[]): string | null {
  const next = uncertainties.find((u) => !asked.includes(u));
  return next ?? null;
}
