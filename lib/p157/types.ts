/** P15.7B 选题候选的结构化契约（不是作者立场，不是自动选题）。 */
export const OPPORTUNITY_TYPES = [
  'personal_experience', 'insight', 'knowledge_link', 'content_extension', 'collision',
] as const;
export type OpportunityType = (typeof OPPORTUNITY_TYPES)[number];

export const OPPORTUNITY_LABEL: Record<OpportunityType, string> = {
  personal_experience: '个人经历型',
  insight: '思想洞察型',
  knowledge_link: '知识关联型',
  content_extension: '内容延伸型',
  collision: '思想碰撞型',
};

export const MATERIAL_LEVELS = ['thin', 'developing', 'ready', 'rich'] as const;
export type MaterialLevel = (typeof MATERIAL_LEVELS)[number];

export type DiscoveryEvidence = {
  type: string;
  id: string;
  excerpt: string;
  /** 共同主题 | 互补 | 冲突 | 演变 | 因果假设 | 可能关联 */
  relation: string;
};

export type DiscoveryCandidate = {
  title: string;
  oneLine: string;
  opportunityTypes: OpportunityType[];
  coreQuestion: string;
  angle: string;
  discoveryReason: string;
  evidence: DiscoveryEvidence[];
  materialSufficiency: MaterialLevel;
  gaps: string[];
  /** 可解释的质量维度，不是总分 */
  quality: Array<{ dimension: string; reason: string; evidenceIds: string[] }>;
  dedupeKey: string;
  /** 规则发现 or 模型发现；无 Key 时绝不冒充 AI */
  origin: 'rule' | 'ai';
  addedValue: string;
};

export type DiscoveryResult = {
  candidates: DiscoveryCandidate[];
  insufficient: boolean;
  reason: string;
  scannedSources: number;
  truncated: boolean;
};
