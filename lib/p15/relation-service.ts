import 'server-only';
import { addIdeaRelation, confirmIdeaRelationWithEvent, rejectIdeaRelation } from '@/lib/repo/idea-relations';
import { listRelationViews } from '@/lib/repo/idea-relations';
import { getInsight } from '@/lib/repo/thought-reviews';
import { assertCardOwned } from '@/lib/repo/thought-evolution';
import { isRelationType } from '@/lib/agent/relation-types';
import type { IdeaRelationRow } from '@/lib/db/schema';

/**
 * P15.2 思想关系建议（§25.2/§25.4）：
 * - 复用 P10 idea_relations 七类关系，不建第二套；
 * - AI 建议一律 source=ai / status=pending，作者用真实事件 id 确认才生效；
 * - related_to（语义相关）永不自动升级为 supports/refutes；只有作者可指定更强关系；
 * - 关系建议必须由一条 relation/conflict 洞察派生，且两端思想卡归属当前 owner。
 */

/** 从洞察派生一条关系建议；强关系（supports/refutes/contradicts）需作者显式指定，不自动推断。 */
export async function suggestRelationFromInsight(input: {
  ownerId: string;
  projectId: string;
  insightId: string;
  fromIdeaId: string;
  toIdeaId: string;
  /** 作者指定的关系类型；不传则降级为 related_to（语义相关，不断言逻辑支持） */
  relationType?: string;
}): Promise<{ relation: IdeaRelationRow | null; reason: string }> {
  const insight = await getInsight(input.ownerId, input.insightId);
  if (!insight) return { relation: null, reason: '洞察不存在或无权访问' };
  if (insight.insightType !== 'relation' && insight.insightType !== 'conflict') {
    return { relation: null, reason: '只有关联或冲突洞察可派生关系建议' };
  }
  if (!(await assertCardOwned(input.ownerId, input.fromIdeaId)) ||
      !(await assertCardOwned(input.ownerId, input.toIdeaId))) {
    return { relation: null, reason: '思想卡不属于当前作者' };
  }
  if (input.fromIdeaId === input.toIdeaId) return { relation: null, reason: '关系两端不能相同' };
  // 语义相关只给 related_to；要升级为支持/反驳必须由作者显式指定。
  const relationType = input.relationType ?? 'related_to';
  if (!isRelationType(relationType)) return { relation: null, reason: '不支持的关系类型' };
  const created = await addIdeaRelation({
    ownerId: input.ownerId,
    projectId: input.projectId,
    fromIdeaId: input.fromIdeaId,
    toIdeaId: input.toIdeaId,
    relationType,
    source: 'ai',
    reason: `来自洞察「${insight.title}」，待作者确认`,
  });
  return {
    relation: created,
    reason: created ? 'AI 建议已生成，待作者确认' : '关系已存在（幂等）',
  };
}

/** 作者确认关系建议：强制真实事件 id 凭据，复用 P10 的 confirmIdeaRelationWithEvent。 */
export async function confirmRelationSuggestion(ownerId: string, relationId: string, eventId: string) {
  return confirmIdeaRelationWithEvent(ownerId, relationId, eventId);
}

/** 作者排除关系建议：必须给原因。 */
export async function rejectRelationSuggestion(ownerId: string, relationId: string, reason: string) {
  return rejectIdeaRelation(ownerId, relationId, reason);
}

/** 列出某项目内关系视图（含 AI 建议与作者确认态）；owner 隔离由 P10 仓储完成。 */
export async function listRelationViewsForProject(ownerId: string, projectId: string) {
  return listRelationViews(ownerId, { projectId });
}
