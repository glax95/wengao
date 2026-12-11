/** P5 对照页视图类型：日期序列化成字符串，供客户端组件消费。 */

export type ViewVersion = {
  id: string;
  variant: 'A' | 'B' | 'A-applied-before';
  title: string;
  claim: string;
  body: string;
  ruleChanges: string[];
  trace: string[];
  createdAt: string;
};

export type ViewEvaluation = {
  id: string;
  dimension: 'writing' | 'reading' | 'author' | 'reach';
  source: 'ai' | 'author' | 'platform' | 'system';
  summary: string;
  evidence: string[];
  opinionFlag: boolean;
  createdAt: string;
};

export type ViewExperiment = {
  id: string;
  ruleId: string;
  status: string;
  hypothesis: string;
  multiVariable: boolean;
  decidedVariant: string;
  /** 当前已应用到正文的版本；刷新后仍可回滚 */
  appliedVariant: 'A' | 'B' | null;
};

export type ViewHistoryItem = {
  id: string;
  status: string;
  multiVariable: boolean;
  decidedVariant: string;
  createdAt: string;
};

export type ViewPreference = {
  ruleId: string;
  preference: string;
  experimentId: string | null;
  updatedAt: string;
} | null;

/** 规则页「历史实验」区用：一条规则的实验次数与偏好结论（不给"已验证有效"）。 */
export type ViewRuleHistory = {
  ruleId: string;
  count: number;
  preference: string;
};

export const DIMENSION_LABELS: Record<string, string> = {
  writing: '写作质量',
  reading: '阅读体验',
  author: '作者偏好',
  reach: '传播效果',
};

export const SOURCE_LABELS: Record<string, string> = {
  ai: '模型意见',
  author: '作者偏好',
  platform: '已补录平台数据',
  system: '系统测量',
};

/** UX-5：实验状态的中文名 + 一句人话解释，供列表页与详情页共用。 */
export const EXPERIMENT_STATUS_LABELS: Record<string, { label: string; hint: string }> = {
  planned: { label: '计划中', hint: '建了实验，对照版本还没生成' },
  running: { label: '进行中', hint: '对照版本已生成，等你比较和决定' },
  done: { label: '已完成', hint: '你已选好偏好，实验可作为一次历史证据' },
  cancelled: { label: '已取消', hint: '没生成对照版本，不参与结论' },
};

export function experimentStatus(status: string): { label: string; hint: string } {
  return EXPERIMENT_STATUS_LABELS[status] ?? { label: status || '未知状态', hint: '状态未识别，请按原样看待' };
}

/**
 * UX-5：来源提示——谁给的、能不能当真读者数据。
 * 纪律：模型意见 ≠ 作者评价 ≠ 真实读者数据；平台数据只有作者补录才存在。
 */
export function evaluationSourceHint(source: string): string {
  if (source === 'ai') return '模型意见，只是参考，不构成读者数据或客观结论';
  if (source === 'author') return '你自己的偏好，代表作者判断，不代表读者';
  if (source === 'platform') return '你补录的平台数据，口径由你填，工具不会自动抓取';
  if (source === 'system') return '本地机械测量，只统计文本本身，不代表传播效果';
  return '来源未识别，先不要当成真实读者数据';
}
