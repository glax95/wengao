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
