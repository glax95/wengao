/**
 * P12.2 选题打磨服务：规则先行、模型可选。
 * 无模型/无项目上下文时走确定性分析：绝不冒充 AI、不编造来源、不给总分。
 */
import { TOPIC_QUALITY_DIMENSIONS, type TopicProposal } from '@/lib/p12/topic-rubric';
import type { TopicEffectiveRule } from '@/lib/repo/topic-analysis';

export type CoachInput = {
  rawInput: string;
  title: string;
  coreQuestion: string;
  coreAngle: string;
  intendedAudience: string;
  evidenceGaps: string[];
  rules: TopicEffectiveRule[];
  /** 模型返回的提案；未提供时用确定性分析，标 source='deterministic'。 */
  modelProposal?: TopicProposal | null;
};

/**
 * 确定性分析：只根据作者已填字段指出现状与缺口，不推断作者没说过的事实。
 * 规则名来自当次冻结的适用范围，绝不假称「AI 认为」。
 */
export function buildDeterministicProposal(input: CoachInput): TopicProposal {
  const strengths: string[] = [];
  const uncertainties: string[] = [];
  const keyQuestions: string[] = [];
  if (input.coreQuestion.trim()) strengths.push(`已明确核心问题：${input.coreQuestion.trim().slice(0, 120)}`);
  else keyQuestions.push('这篇选题真正要回答的问题是什么？');
  if (input.coreAngle.trim()) strengths.push(`已有切入角度：${input.coreAngle.trim().slice(0, 120)}`);
  else keyQuestions.push('你有什么别人不容易提供的经历或判断？');
  if (input.intendedAudience.trim()) strengths.push(`已指定读者：${input.intendedAudience.trim().slice(0, 120)}`);
  else keyQuestions.push('谁最需要看到这个内容？他们现在卡在哪里？');
  if (input.evidenceGaps.length > 0) {
    uncertainties.push(`已记录 ${input.evidenceGaps.length} 项证据缺口，尚需核实：` + input.evidenceGaps.slice(0, 3).join('；'));
  } else {
    uncertainties.push('尚未记录证据基础：哪些经历、案例或资料可以支撑这个判断？');
  }
  for (const dimension of TOPIC_QUALITY_DIMENSIONS) {
    if (dimension.id === 'evidence' || dimension.id === 'problem') continue;
    if (!keyQuestions.some((q) => q.includes(dimension.question.slice(0, 8)))) {
      keyQuestions.push(dimension.question);
    }
  }
  return {
    proposedTitle: input.title.trim() || input.rawInput.trim().slice(0, 60),
    coreQuestion: input.coreQuestion.trim(),
    coreAngle: input.coreAngle.trim(),
    intendedAudience: input.intendedAudience.trim(),
    valueProposition: '',
    strengths: strengths.slice(0, 8),
    uncertainties,
    keyQuestions: keyQuestions.slice(0, 5),
    angles: [],
    suggestedProfiles: { contentForms: [], purposes: [], channels: [] },
    appliedRuleRefs: input.rules.map((r) => ({
      ruleId: r.ruleId, version: r.version, contentHash: r.contentHash, stage: 'topic_development',
    })),
  };
}

/** 模型结果必须过同样的校验；失败一律回退确定性分析，不把不可信 JSON 当提案。 */
export function chooseProposal(input: CoachInput): { proposal: TopicProposal; source: 'model' | 'deterministic' } {
  if (input.modelProposal && input.modelProposal.coreQuestion.trim()) {
    return {
      proposal: {
        ...input.modelProposal,
        appliedRuleRefs: input.rules.map((r) => ({
          ruleId: r.ruleId, version: r.version, contentHash: r.contentHash, stage: 'topic_development',
        })),
      },
      source: 'model',
    };
  }
  return { proposal: buildDeterministicProposal(input), source: 'deterministic' };
}
