/**
 * AI 原生思想写作工作台的共享类型契约（P0 地基）。
 *
 * 与旧「不代写」教练的关系：旧类型（CoachBrief / QuestionItem）在这些类型上做可选
 * 扩展，默认不产出可粘贴正文；只有驾驶等级进入协作/自动区间且来源可溯时，才允许
 * 生成带 trace 的建议段落。这是数据结构层面的松绑，不靠提示词自觉。
 *
 * 术语纪律：本文件的 L0–L4 一律指「驾驶等级」，与「规格 L3（里程碑规格）」无关。
 */

/** 驾驶等级：采用文档二 L0–L4 五级（决策 Q1 已拍板）。 */
export type DriveLevel = 'L0' | 'L1' | 'L2' | 'L3' | 'L4';

export const DRIVE_LEVELS: readonly DriveLevel[] = ['L0', 'L1', 'L2', 'L3', 'L4'];

/** 驾驶等级的人话说明，供控件、设置页与导出标注共用。 */
export const DRIVE_LEVEL_LABELS: Record<DriveLevel, string> = {
  L0: '纯手动：工具只做门禁与归档，不提建议',
  L1: '辅助：追问与判定提示，正文仍由作者写',
  L2: '协作：可生成带来源的段落建议，作者逐段采纳',
  L3: '高度自动：按框架起草初稿，作者审定',
  L4: '完全自动：AI 完成初稿，作者只做最终签字',
};

/** 是否允许 AI 起草正文：L2 起进入协作，可产出建议段落。 */
export function allowsDraft(level: DriveLevel | undefined): boolean {
  return level === 'L2' || level === 'L3' || level === 'L4';
}

/** 是否属于自动挡：L3/L4 下 AI 腔等硬约束降为警示，由作者/批判编辑裁决。 */
export function isAutoDrive(level: DriveLevel | undefined): boolean {
  return level === 'L3' || level === 'L4';
}

/** 五类数据来源，保存与导出必须分标签，不得混写（规格第 3.3 节；P7 增 confirmed）。 */
export type SourceKind = 'user' | 'confirmed' | 'knowledge' | 'external' | 'ai';

export const SOURCE_LABELS: Record<SourceKind, string> = {
  user: '作者原话',
  confirmed: '作者已确认',
  knowledge: '个人知识库',
  external: '外部资料',
  ai: 'AI 生成',
};

/** 六个 Agent 角色（文档一四种参与程度映射进 L1–L4）。 */
export type AgentRole =
  | 'editor-in-chief'
  | 'thought-coach'
  | 'researcher'
  | 'structure-editor'
  | 'writing-editor'
  | 'critical-editor';

export const AGENT_ROLES: readonly AgentRole[] = [
  'editor-in-chief',
  'thought-coach',
  'researcher',
  'structure-editor',
  'writing-editor',
  'critical-editor',
];

export const AGENT_ROLE_LABELS: Record<AgentRole, string> = {
  'editor-in-chief': '主编',
  'thought-coach': '思想教练',
  researcher: '研究员',
  'structure-editor': '结构编辑',
  'writing-editor': '写作编辑',
  'critical-editor': '批判编辑',
};

/** 一段可采纳/拒绝的建议正文，必须能追溯到来源，否则判为无依据生成。 */
export type DraftSuggestion = {
  text: string;
  source: SourceKind;
  /** 关联的作者观点 / 素材 / 规则 id，非空才算有依据 */
  trace: string[];
  role: AgentRole;
  /** 落在哪一章 */
  chapterIdx: number;
  /** 插在该章第几段之后（从 0 起），不填表示附在章末 */
  afterParagraph?: number;
};

/**
 * 规则 pass 的签字（决策 Q9）：
 * 核心 8 条必须 signedBy='author'；书中/自定义允许 'ai'，但须带落位证据且作者可推翻。
 */
export type RuleSignature = {
  ruleId: string;
  pass: boolean;
  evidence: string;
  source: SourceKind;
  signedBy: 'author' | 'ai';
  signedAt?: string;
  /** 作者一键推翻 AI 自判；推翻后该条不再算通过 */
  overturned?: boolean;
};

/** 审校新增可选入参：签字路径（Q9）与驾驶等级（影响硬约束强度）。 */
export type AuditOptions = {
  signatures?: RuleSignature[];
  driveLevel?: DriveLevel;
};
