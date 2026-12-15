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

/** P16: 模型状态。rule=纯规则；model=真实模型；fallback=模型失败后规则兜底；unconfigured=无 Key。 */
export type DiscoveryModelStatus = 'rule' | 'model' | 'fallback' | 'unconfigured';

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
  /** 主题身份键：与证据集合分离，跨扫描稳定 */
  themeKey: string;
  dedupeKey: string;
  /** 规则发现 or 模型发现；无 Key 时绝不冒充 AI */
  origin: 'rule' | 'ai';
  addedValue: string;
  /** P16: 本候选的模型状态与降级原因 */
  modelStatus: DiscoveryModelStatus;
  degradedReason: string;
  /** P16: 原始来源 lineage，转正式 Topic 时完整保留 */
  lineage: Array<{ type: string; id: string; relation?: string }>;
};

/** P16: 扫描报告——真实扫描数/截断范围/失败来源，供 UI 如实展示 */
export type ScanReport = {
  scanCount: number;
  truncatedTypes: string[];
  hasMore: boolean;
  failedSources: string[];
  modelStatus: DiscoveryModelStatus;
  degradedReason: string;
  scope: Record<string, unknown>;
};

export type DiscoveryResult = {
  candidates: DiscoveryCandidate[];
  insufficient: boolean;
  reason: string;
  scannedSources: number;
  truncated: boolean;
  /** P16: 模型状态与降级原因，AI 零候选/失败不得显示为成功 */
  modelStatus: DiscoveryModelStatus;
  degradedReason: string;
  /** P16: 扫描报告 */
  scan: ScanReport;
};
