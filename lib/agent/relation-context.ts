import { RELATION_LABELS, usableAsEvidence } from './relation-types';

/**
 * P11.4a 给 Agent 的关系上下文：必须同时给方向、两端摘要、类型、状态、
 * 确认依据与来源；只有 supports/refutes 且已确认才标为可论证证据。
 * 纯函数，接收仓储已做 owner 过滤的视图，不在此处重新查库。
 */

export type ContextEndpoint = {
  side?: string;
  targetKind: string;
  targetId: string;
  targetProjectId?: string | null;
  sourceRef?: string | null;
  versionId?: string | null;
  contentHash?: string | null;
  offset?: number | null;
  length?: number | null;
  snapshotText?: string | null;
};

export type RelationContextInput = {
  id: string;
  relationType: string;
  relationSemantic?: string | null;
  status: string;
  source: string;
  confirmedRef?: string | null;
  direction?: string;
  fromEndpoints?: ContextEndpoint[];
  toEndpoints?: ContextEndpoint[];
  confirmationBasis?: {
    eventType: string;
    sourceRef: string;
    actor: string;
  } | null;
};

export type RelationContextLine = {
  id: string;
  direction: string;
  relation: string;
  semantic: string;
  status: string;
  from: string;
  to: string;
  confirmation: string;
  source: string;
  evidence: boolean;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const KIND_LABEL: Record<string, string> = {
  idea_card: '思想卡',
  knowledge_source: '知识源',
  knowledge_chunk: '知识块',
  message: '消息',
  output_block: '输出块',
};

function summarize(endpoint: ContextEndpoint | undefined, fallback: string): string {
  if (!endpoint) return fallback;
  const kind = KIND_LABEL[endpoint.targetKind] ?? endpoint.targetKind;
  const locator = endpoint.offset !== null && endpoint.offset !== undefined
    ? `@${endpoint.offset}${endpoint.length ? `+${endpoint.length}` : ''}` : '';
  const text = (endpoint.snapshotText ?? '').replace(/\s+/g, ' ').slice(0, 80);
  return `${kind} ${endpoint.targetId.slice(0, 8)}${locator}${text ? `「${text}」` : ''}`;
}

function summaryOf(endpoints: ContextEndpoint[] | undefined, fallback: string): string {
  if (!endpoints || endpoints.length === 0) return fallback;
  return endpoints.map((e) => summarize(e, fallback)).join('；');
}

function confirmationOf(relation: RelationContextInput): string {
  if (relation.confirmationBasis) {
    const { eventType, sourceRef, actor } = relation.confirmationBasis;
    return `${eventType}:${sourceRef.slice(0, 8)} by ${actor}`;
  }
  return relation.confirmedRef ? relation.confirmedRef.slice(0, 24) : '无';
}

function sourceOf(relation: RelationContextInput): string {
  const refs = [...(relation.fromEndpoints ?? []), ...(relation.toEndpoints ?? [])]
    .map((e) => e.sourceRef)
    .filter((v): v is string => Boolean(v));
  return refs.length > 0 ? refs.slice(0, 3).join(' / ').slice(0, 160) : relation.source;
}

/** 结构化上下文：供 Agent 拼 prompt 时逐条引用，不用自行猜另一端。 */
export function buildRelationContext(relations: RelationContextInput[]): RelationContextLine[] {
  return relations.map((relation) => {
    const label = RELATION_LABELS[relation.relationType as keyof typeof RELATION_LABELS] ?? relation.relationType;
    const direction = relation.direction === 'to' ? '对端→本卡' : '本卡→对端';
    return {
      id: relation.id,
      direction,
      relation: label,
      semantic: relation.relationSemantic ?? 'general',
      status: relation.status,
      from: summaryOf(relation.fromEndpoints, '思想卡(默认端点)'),
      to: summaryOf(relation.toEndpoints, '思想卡(默认端点)'),
      confirmation: confirmationOf(relation),
      source: sourceOf(relation),
      evidence: usableAsEvidence({
        relation: relation.relationType,
        source: relation.source,
        status: relation.status,
        confirmedRef: relation.confirmedRef ?? undefined,
      }) && !(
        relation.source === 'ai'
        && relation.status === 'confirmed'
        && UUID.test(relation.confirmedRef ?? '')
        && !relation.confirmationBasis
      ),
    };
  });
}

/** 面向人的单行摘要：写进 prompt 时每条关系自带两端与凭据，不只一端。 */
export function formatRelationContext(relations: RelationContextInput[]): string {
  return buildRelationContext(relations)
    .map((line) => [
      `[${line.id.slice(0, 8)}] ${line.direction} ${line.relation}/${line.semantic} ${line.status}`,
      `from=${line.from}`,
      `to=${line.to}`,
      `依据=${line.confirmation}`,
      `来源=${line.source}`,
      line.evidence ? '可直接作论证证据' : '仅结构/来源关联，不自动升级',
    ].join(' | '))
    .join('\n');
}
