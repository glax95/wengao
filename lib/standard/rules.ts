import { DEFAULT_RULES } from '@/lib/standard/default-rules';

/**
 * 规则类型与纯函数。
 *
 * 规则内容不再由这里硬编码：页面、门禁、朱批与审校都接收数据库里的规则列表。
 * DEFAULT_RULES 只用于首次 seeding 和公开介绍页的「预置模板」说明。
 */

/**
 * 创作生命周期阶段。P12 追加选题三阶段与 research；旧值全部保留，
 * 历史规则的空 stage_scope 仍按「全阶段适用」解释，无需迁移。
 */
export const RULE_STAGES = [
  'topic_discovery', 'topic_evaluation', 'topic_development',
  'research', 'setup', 'interview', 'outline', 'drafting', 'draft', 'review', 'audit',
] as const;
export type RuleStage = (typeof RULE_STAGES)[number];

export type EditorialRule = {
  /** 稳定 key：预置规则沿用原 id，自定义规则为 custom-*；审校记录里存这个值 */
  id: string;
  /** 数据库主键 uuid；预置模板对象没有值，人工判定表按它关联 */
  uuid?: string;
  name: string;
  rule: string;
  plain: string;
  check: string;
  origin: string;
  stage: RuleStage;
  ask: string[];
};

/** 数据库里的规则记录：id 是稳定 key，uuid 才是表主键。 */
export type RuleRecord = EditorialRule & {
  uuid: string;
  builtIn: boolean;
  position: number;
};

export type ProjectRule = RuleRecord & { enabled: boolean };

export type StandardAuditItem = {
  id: string;
  pass: boolean;
  /** 判定依据：pass 要指到具体句子，fail 要写清缺什么 */
  evidence: string;
};

/** 自定义规则的人工判定，由作者在审校页写下证据。 */
export type RuleJudgment = {
  ruleId: string;
  pass: boolean;
  evidence: string;
};

/** 按 key 在给定规则表里找一条；不传规则表时回退到预置模板。 */
export function ruleById(id: string, rules: EditorialRule[] = DEFAULT_RULES): EditorialRule | undefined {
  return rules.find((r) => r.id === id);
}

/** 取规则的中文名；未知 id 原样返回，便于排查历史落库数据。 */
export function ruleName(id: string, rules: EditorialRule[] = DEFAULT_RULES): string {
  return ruleById(id, rules)?.name ?? id;
}

/** 生成可直接放进导出文件的规则块；只包含传进来的启用规则。 */
export function makeStandardBlock(rules: EditorialRule[]): string {
  return [
    `【写作规则 · ${rules.length} 条，逐条硬性，违反任意一条即不合格】`,
    ...rules.map((r, i) => `${i + 1}. ${r.name}：${r.rule}\n   验收：${r.check}`),
  ].join('\n');
}

/** 默认规则 key 列表，仅供种子与公开介绍页使用。 */
export const DEFAULT_RULE_IDS = DEFAULT_RULES.map((r) => r.id);

/** 公开介绍页用的别名；审校、门禁、朱批一律接数据库传进来的规则表。 */
export const EDITORIAL_RULES = DEFAULT_RULES;

/** 把一条数据库记录转成纯规则对象；页面与引擎只认这个形状。 */
export function toEditorialRule(record: {
  key: string;
  name: string;
  ruleText: string;
  plain: string;
  checkText: string;
  origin: string;
  stage: string;
  ask: string[];
}): EditorialRule {
  return {
    id: record.key,
    name: record.name,
    rule: record.ruleText,
    plain: record.plain,
    check: record.checkText,
    origin: record.origin,
    stage: (RULE_STAGES.includes(record.stage as RuleStage) ? record.stage : 'draft') as RuleStage,
    ask: record.ask,
  };
}

/**
 * 没有机械判据的规则：包括作者自定义规则和从书里引入的书中规则。
 * 工具不替它们判通过，只能由作者在审校页写下证据。
 */
export function isCustomRule(rule: EditorialRule): boolean {
  return !DEFAULT_RULE_IDS.includes(rule.id);
}
