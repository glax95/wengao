/**
 * P10.1 思想对象关系类型与纪律（纯函数）。
 *
 * 关系不等于证明：related_to 永远不能自动升级为支持/反驳/依赖；
 * AI 建议关系在作者确认前不得当事实引用。
 */

export const RELATION_TYPES = [
  'supports',
  'refutes',
  'derives_from',
  'depends_on',
  'contradicts',
  'related_to',
  'sourced_from',
] as const;

export type RelationType = (typeof RELATION_TYPES)[number];

export const RELATION_LABELS: Record<RelationType, string> = {
  supports: '支持',
  refutes: '反驳',
  derives_from: '推导自',
  depends_on: '依赖于',
  contradicts: '与…冲突',
  related_to: '相关',
  sourced_from: '来源于',
};

/** 判断给定字符串是否是七类合法关系之一。 */
export function isRelationType(value: unknown): value is RelationType {
  return typeof value === 'string' && (RELATION_TYPES as readonly string[]).includes(value);
}

/** P11.4a：只有 supports/refutes 可直接承担论证作用；其余都是结构/来源/一般关联。 */
export function isEvidenceRelation(relation: string): boolean {
  return relation === 'supports' || relation === 'refutes';
}

/**
 * 可否作为作者已确认的论据使用：status 必须 confirmed；
 * AI 建议还要有非空确认凭据（仓储层进一步校验它指向真实事件），excluded 一律不可用。
 */
export function usableAsEvidence(input: {
  relation: string;
  source: string;
  status: string;
  confirmedRef?: string | null | undefined;
}): boolean {
  if (input.status !== 'confirmed') return false;
  if (!isEvidenceRelation(input.relation)) return false;
  if (input.source === 'ai') return Boolean(input.confirmedRef);
  return input.source === 'user';
}
