/**
 * P11.5 多维消融类型：experiment_type 判定、生成条件校验与规则集指纹。
 *
 * 判定口径（不可放宽）：
 * - 同形态只改一条规则 = rule；同形态换目的 = purpose；同形态换渠道 = channel；
 * - 只要跨内容形态，一律 multi_factor，接口与 UI 都必须拒绝把它标成 channel/rule/purpose。
 *
 * 纯函数 + Node 哈希：不读数据库、不调模型。
 */

import { createHash } from 'node:crypto';
import { isChannelFamily, isContentForm, isWritingPurpose } from '@/lib/p11/taxonomy';

export const EXPERIMENT_TYPES = ['rule', 'purpose', 'channel', 'multi_factor'] as const;
export type ExperimentType = (typeof EXPERIMENT_TYPES)[number];

export const EXPERIMENT_TYPE_LABELS: Record<ExperimentType, string> = {
  rule: '换一条规则（同形态）',
  purpose: '换写作目的（同形态）',
  channel: '换渠道（同形态）',
  multi_factor: '多因素对照（含跨形态）',
};

/** 实验类型的中文标签；未知类型原样返回，不伪造名称。 */
export function experimentTypeLabel(type: string): string {
  return EXPERIMENT_TYPE_LABELS[type as ExperimentType] ?? type;
}

/** 生成条件：缺任何一项都说明这次对照不可归因，必须拒绝落库。 */
export type AblationCondition = {
  form: string;
  purpose: string;
  channelFamily: string;
  ruleSetHash: string;
  model: string;
  /** 对照前基线，用于判定是否跨形态；旧实验可缺省 */
  baselineForm?: string | undefined;
  baselinePurpose?: string | undefined;
  baselineChannelFamily?: string | undefined;
  [key: string]: unknown;
};

/** 规则集指纹：排序后哈希，避免顺序不同造成假差异。 */
export function ruleSetFingerprint(ruleIds: string[]): string {
  const normalized = [...new Set(ruleIds.filter((id) => id.trim().length > 0))].sort();
  return createHash('sha256').update(normalized.join('\u0001')).digest('hex').slice(0, 16);
}

/** 条件必填项校验；返回 null 表示合格。 */
export function validateCondition(condition: Partial<AblationCondition> | null | undefined): string | null {
  if (!condition || typeof condition !== 'object') return '实验必须记录生成条件（形态/目的/渠道/规则集/模型）';
  if (!condition.form || !isContentForm(condition.form)) return '实验条件缺内容形态或形态不合法';
  if (!condition.purpose || !isWritingPurpose(condition.purpose)) return '实验条件缺写作目的或目的不合法';
  if (!condition.channelFamily || !isChannelFamily(condition.channelFamily)) return '实验条件缺渠道族或渠道不合法';
  if (!condition.ruleSetHash) return '实验条件缺规则集指纹，无法判断改了哪条规则';
  if (!condition.model) return '实验条件缺模型名，改完不可归因';
  return null;
}

/** 是否跨内容形态：只有明确给出基线形态时才能判定，缺省按未跨形态处理。 */
export function isCrossForm(condition: Partial<AblationCondition>): boolean {
  return Boolean(condition.baselineForm) && condition.baselineForm !== condition.form;
}

/**
 * 由「改了什么」反推实验类型。任何形态变化直接 multi_factor，不做例外。
 */
export function deriveExperimentType(input: {
  formChanged: boolean;
  purposeChanged: boolean;
  channelChanged: boolean;
  ruleChanged: boolean;
}): ExperimentType {
  if (input.formChanged) return 'multi_factor';
  const changedCount = [input.purposeChanged, input.channelChanged, input.ruleChanged].filter(Boolean).length;
  if (changedCount > 1) return 'multi_factor';
  if (input.purposeChanged) return 'purpose';
  if (input.channelChanged) return 'channel';
  return 'rule';
}

/**
 * 类型与条件一致性校验：这是「跨形态不许标 channel」的唯一闸门。
 * 返回 null 表示一致；否则返回人话错误，接口直接 400。
 */
export function validateExperimentType(
  experimentType: string,
  condition: Partial<AblationCondition> | null | undefined,
): string | null {
  if (!EXPERIMENT_TYPES.includes(experimentType as ExperimentType)) return '未知的实验类型';
  const conditionError = validateCondition(condition);
  if (conditionError) return conditionError;
  const given = condition as AblationCondition;
  if (isCrossForm(given) && experimentType !== 'multi_factor') {
    return '跨内容形态的对照只能记为多因素（multi_factor），不能标成 channel / purpose / rule';
  }
  if (experimentType === 'rule' && given.baselinePurpose && given.baselinePurpose !== given.purpose) {
    return '换了写作目的就记为 purpose，不能标成 rule';
  }
  if (experimentType === 'rule' && given.baselineChannelFamily && given.baselineChannelFamily !== given.channelFamily) {
    return '换了渠道就记为 channel，不能标成 rule';
  }
  if (experimentType === 'channel' && given.baselinePurpose && given.baselinePurpose !== given.purpose) {
    return '同时换了目的与渠道属于多因素，不能只标 channel';
  }
  if (experimentType === 'purpose' && given.baselineChannelFamily && given.baselineChannelFamily !== given.channelFamily) {
    return '同时换了目的与渠道属于多因素，不能只标 purpose';
  }
  return null;
}
