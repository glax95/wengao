import 'server-only';
import { and, eq, inArray, or } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  ideaCards,
  ideaRelations,
  knowledgeChunks,
  knowledgeSources,
  messages,
  outputBlocks,
  relationEndpoints,
  type RelationEndpointRow,
} from '@/lib/db/schema';

/**
 * P11.4a 关系端点：默认思想卡端点由 0016 触发器补齐，自定义端点在此校验归属并覆盖。
 * 允许同作者跨项目连边；target_project_id 保留真实落点，删除时按端点双向清边。
 */

export const ENDPOINT_TARGET_KINDS = [
  'idea_card', 'knowledge_source', 'knowledge_chunk', 'message', 'output_block',
] as const;
export type EndpointTargetKind = (typeof ENDPOINT_TARGET_KINDS)[number];

export type EndpointInput = {
  targetKind: string;
  targetId: string;
  sourceRef?: string | undefined;
  versionId?: string | null | undefined;
  contentHash?: string | undefined;
  offset?: number | null | undefined;
  length?: number | null | undefined;
  snapshotText?: string | undefined;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isKind(value: string): value is EndpointTargetKind {
  return (ENDPOINT_TARGET_KINDS as readonly string[]).includes(value);
}

function checkedRange(value: number | null | undefined, label: string): number | null {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || value < 0 || value > 2_000_000) throw new Error(`${label} 超出范围`);
  return value;
}

type ResolvedTarget = {
  projectId: string | null;
  sourceRef: string;
  versionId: string | null;
  contentHash: string;
  snapshotText: string;
};

async function resolveTarget(ownerId: string, input: EndpointInput): Promise<ResolvedTarget> {
  if (!UUID.test(input.targetId)) throw new Error('端点对象编号格式不正确');
  if (!isKind(input.targetKind)) throw new Error('不支持的关系端点类型');
  let row: ResolvedTarget | undefined;
  if (input.targetKind === 'idea_card') {
    const found = await db.select({
      projectId: ideaCards.projectId, sourceRef: ideaCards.sourceRef, content: ideaCards.content,
    }).from(ideaCards)
      .where(and(eq(ideaCards.id, input.targetId), eq(ideaCards.ownerId, ownerId)))
      .limit(1);
    row = found[0] && {
      projectId: found[0].projectId, sourceRef: found[0].sourceRef,
      versionId: null, contentHash: '', snapshotText: found[0].content,
    };
  } else if (input.targetKind === 'knowledge_source') {
    const found = await db.select({
      projectId: knowledgeSources.projectId, content: knowledgeSources.content, name: knowledgeSources.name,
    }).from(knowledgeSources)
      .where(and(eq(knowledgeSources.id, input.targetId), eq(knowledgeSources.ownerId, ownerId)))
      .limit(1);
    row = found[0] && {
      projectId: found[0].projectId, sourceRef: found[0].name,
      versionId: null, contentHash: '', snapshotText: found[0].content,
    };
  } else if (input.targetKind === 'knowledge_chunk') {
    const found = await db.select({
      projectId: knowledgeChunks.projectId, content: knowledgeChunks.content,
      contentHash: knowledgeChunks.contentHash, sourceId: knowledgeChunks.sourceId,
    }).from(knowledgeChunks)
      .where(and(eq(knowledgeChunks.id, input.targetId), eq(knowledgeChunks.ownerId, ownerId)))
      .limit(1);
    row = found[0] && {
      projectId: found[0].projectId, sourceRef: found[0].sourceId,
      versionId: null, contentHash: found[0].contentHash, snapshotText: found[0].content,
    };
  } else if (input.targetKind === 'message') {
    const found = await db.select({
      projectId: messages.projectId, content: messages.content, role: messages.role,
    }).from(messages)
      .where(and(eq(messages.id, input.targetId), eq(messages.ownerId, ownerId)))
      .limit(1);
    row = found[0] && {
      projectId: found[0].projectId, sourceRef: found[0].role,
      versionId: null, contentHash: '', snapshotText: found[0].content,
    };
  } else {
    const found = await db.select({
      projectId: outputBlocks.projectId, content: outputBlocks.content,
      contentHash: outputBlocks.contentHash, outputId: outputBlocks.outputId,
    }).from(outputBlocks)
      .where(and(eq(outputBlocks.id, input.targetId), eq(outputBlocks.ownerId, ownerId)))
      .limit(1);
    row = found[0] && {
      projectId: found[0].projectId, sourceRef: found[0].outputId,
      versionId: null, contentHash: found[0].contentHash, snapshotText: found[0].content,
    };
  }
  if (!row) throw new Error('关系端点对象不存在或不属于你');
  return row;
}

async function writeEndpoint(
  ownerId: string,
  projectId: string,
  relationId: string,
  side: 'from' | 'to',
  input: EndpointInput,
): Promise<string> {
  const target = await resolveTarget(ownerId, input);
  const values = {
    ownerId,
    projectId,
    relationId,
    side,
    targetKind: input.targetKind,
    targetId: input.targetId,
    targetProjectId: target.projectId,
    sourceRef: input.sourceRef ?? target.sourceRef,
    versionId: input.versionId ?? target.versionId,
    contentHash: input.contentHash ?? target.contentHash,
    offset: checkedRange(input.offset, '偏移'),
    length: checkedRange(input.length, '长度'),
    snapshotText: (input.snapshotText ?? target.snapshotText).slice(0, 2000),
  };
  const rows = await db.insert(relationEndpoints).values(values)
    .onConflictDoUpdate({
      target: [relationEndpoints.relationId, relationEndpoints.side],
      set: {
        targetKind: values.targetKind,
        targetId: values.targetId,
        targetProjectId: values.targetProjectId,
        sourceRef: values.sourceRef,
        versionId: values.versionId,
        contentHash: values.contentHash,
        offset: values.offset,
        length: values.length,
        snapshotText: values.snapshotText,
      },
    })
    .returning({ id: relationEndpoints.id });
  const created = rows[0];
  if (!created) throw new Error('关系端点写入失败');
  return created.id;
}

/** 覆盖两端端点并回写关系上的端点指针；未传的一端沿用触发器写入的思想卡端点。 */
export async function upsertRelationEndpoints(
  ownerId: string,
  projectId: string,
  relationId: string,
  endpoints: { from?: EndpointInput | undefined; to?: EndpointInput | undefined },
): Promise<void> {
  const sides: Array<'from' | 'to'> = ['from', 'to'];
  const patch: { fromEndpointId?: string; toEndpointId?: string; originProjectId?: string } = {};
  for (const side of sides) {
    const custom = endpoints[side];
    const existing = await db.select({ id: relationEndpoints.id, targetProjectId: relationEndpoints.targetProjectId })
      .from(relationEndpoints)
      .where(and(eq(relationEndpoints.relationId, relationId), eq(relationEndpoints.side, side)))
      .limit(1);
    const endpointId = custom
      ? await writeEndpoint(ownerId, projectId, relationId, side, custom)
      : existing[0]?.id;
    if (endpointId) {
      if (side === 'from') patch.fromEndpointId = endpointId;
      else {
        patch.toEndpointId = endpointId;
        const saved = await db.select({ targetProjectId: relationEndpoints.targetProjectId })
          .from(relationEndpoints)
          .where(eq(relationEndpoints.id, endpointId))
          .limit(1);
        if (saved[0]?.targetProjectId) patch.originProjectId = saved[0].targetProjectId;
      }
    }
  }
  if (Object.keys(patch).length > 0) {
    await db.update(ideaRelations).set(patch)
      .where(and(eq(ideaRelations.id, relationId), eq(ideaRelations.ownerId, ownerId)));
  }
}

/** 按关系 id 批量读取端点并分组，供列表和 Agent 上下文一次取齐两端。 */
export async function listRelationEndpoints(
  ownerId: string,
  relationIds: string[],
): Promise<Map<string, RelationEndpointRow[]>> {
  const grouped = new Map<string, RelationEndpointRow[]>();
  if (relationIds.length === 0) return grouped;
  const rows = await db.select().from(relationEndpoints)
    .where(and(eq(relationEndpoints.ownerId, ownerId), inArray(relationEndpoints.relationId, relationIds)));
  for (const row of rows) {
    const list = grouped.get(row.relationId) ?? [];
    list.push(row);
    grouped.set(row.relationId, list);
  }
  return grouped;
}

/** 删除思想卡/项目对象时反查相关关系 id，兼容跨项目边。 */
export async function findRelationIdsByTargets(
  ownerId: string,
  targets: Array<{ targetKind: string; targetId: string }>,
): Promise<string[]> {
  if (targets.length === 0) return [];
  const conditions = targets.map((t) => and(
    eq(relationEndpoints.targetKind, t.targetKind),
    eq(relationEndpoints.targetId, t.targetId),
  ));
  const rows = await db.select({ relationId: relationEndpoints.relationId })
    .from(relationEndpoints)
    .where(and(eq(relationEndpoints.ownerId, ownerId), or(...conditions)));
  return [...new Set(rows.map((r) => r.relationId))];
}

/** 按端点记录的目标项目反查关系 id，用于项目删除时清跨项目边。 */
export async function findRelationIdsByTargetProjects(ownerId: string, projectIds: string[]): Promise<string[]> {
  if (projectIds.length === 0) return [];
  const rows = await db.select({ relationId: relationEndpoints.relationId })
    .from(relationEndpoints)
    .where(and(eq(relationEndpoints.ownerId, ownerId), inArray(relationEndpoints.targetProjectId, projectIds)));
  return [...new Set(rows.map((r) => r.relationId))];
}

/** 删除一组关系对应的全部端点行，返回删除条数。 */
export async function deleteRelationEndpointsForRelations(ownerId: string, relationIds: string[]): Promise<number> {
  if (relationIds.length === 0) return 0;
  const rows = await db.delete(relationEndpoints)
    .where(and(eq(relationEndpoints.ownerId, ownerId), inArray(relationEndpoints.relationId, relationIds)))
    .returning({ id: relationEndpoints.id });
  return rows.length;
}
