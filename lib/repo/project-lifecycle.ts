import 'server-only';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  ablationConclusions,
  ablationEvaluations,
  ablationExperiments,
  ablationProvenance,
  ablationVersions,
  agentHandoffs,
  assetExtractionSuggestions,
  agentTasks,
  audits,
  blindReviews,
  chapterVersions,
  chapters,
  confirmationEvents,
  draftAdoptions,
  evaluationResults,
  growthExperiments,
  ideaCards,
  ideaRelations,
  interviews,
  llmCalls,
  messages,
  outlineProposals,
  outputBlocks,
  toolSelections,
  resolvedProfileSnapshots,
  projectDeletionEvents,
  projectFirstRuns,
  projectRevisions,
  projectRules,
  projects,
  relationEndpoints,
  ruleJudgments,
  rulePreferences,
  styleFeedback,
  stylePreferences,
  workMetrics,
  works,
  writingContextSnapshots,
  writingOutputs,
  writingTaskProfiles,
} from '@/lib/db/schema';
import { confirmationSourceRefsInProjects } from './confirmation-events';

/**
 * P8.4 项目数据生命周期：删除/归档与关联清理。
 *
 * 纪律：
 * - 严格按「先子后父」顺序，全部在单一事务内完成，任一步失败整体回滚；
 * - 只删项目作用域表，作者级资产（rules/rule_meta/style_profiles/llm_settings/
 *   llm_quotas/knowledge_sources 作者级、users）绝不误删；
 * - 运行中/待处理任务默认拒绝删除（返回 conflict），避免后台继续写孤儿；
 * - 删除审计只写最小元数据与各表行数，不含正文/密钥/Prompt。
 */

export type DeleteResult =
  | { ok: true; tableCounts: Record<string, number> }
  | { ok: false; reason: 'not-found' | 'running-tasks' };

/**
 * 全部带 project_id 的项目作用域表，按删除顺序（先子后父）排列。
 * 作者级表不在此列：rules / rule_meta / style_profiles / llm_settings /
 * llm_quotas / llm_quota_reservations / idempotency_operations / knowledge_sources(作者级)。
 * idempotency_operations 无 project_id，保留其审计摘要不随项目删除（TTL 自清）。
 */
const PROJECT_SCOPED_TABLES = [
  // P11.1 输出子表先于输出本体；channel_profiles 是作者/系统级，不随项目删除。
  { name: 'output_blocks', table: outputBlocks },
  // P11.5 逐项评价与配对盲评挂在输出上，随项目删除；evaluation_rubrics 是作者/系统级资产，保留。
  { name: 'evaluation_results', table: evaluationResults },
  { name: 'blind_reviews', table: blindReviews },
  // P11.2 工具选择随项目删除；tool_definitions/rule_applicabilities/workflow_definitions 是作者级资产，不随项目删。
  { name: 'tool_selections', table: toolSelections },
  { name: 'writing_task_profiles', table: writingTaskProfiles },
  { name: 'writing_outputs', table: writingOutputs },
  // P10.1 关系边先于思想卡删除，避免项目删除后留下悬空关系。
  { name: 'idea_relations', table: ideaRelations },
  { name: 'asset_extraction_suggestions', table: assetExtractionSuggestions },
  { name: 'style_feedback', table: styleFeedback },
  { name: 'chapter_versions', table: chapterVersions },
  { name: 'messages', table: messages },
  { name: 'idea_cards', table: ideaCards },
  { name: 'outline_proposals', table: outlineProposals },
  { name: 'writing_context_snapshots', table: writingContextSnapshots },
  { name: 'agent_handoffs', table: agentHandoffs },
  { name: 'llm_calls', table: llmCalls },
  { name: 'project_first_runs', table: projectFirstRuns },
  { name: 'draft_adoptions', table: draftAdoptions },
  { name: 'project_rules', table: projectRules },
  { name: 'rule_judgments', table: ruleJudgments },
  { name: 'rule_preferences', table: rulePreferences },
  { name: 'interviews', table: interviews },
  { name: 'audits', table: audits },
  { name: 'chapters', table: chapters },
  { name: 'ablation_versions', table: ablationVersions },
  { name: 'ablation_evaluations', table: ablationEvaluations },
  { name: 'ablation_provenance', table: ablationProvenance },
  { name: 'ablation_conclusions', table: ablationConclusions },
  { name: 'ablation_experiments', table: ablationExperiments },
  { name: 'agent_tasks', table: agentTasks },
  { name: 'project_revisions', table: projectRevisions },
] as const;

/** 通过 work_id 间接归属的表（works 本身有 project_id，子表没有）。 */
const WORK_CHILD_TABLES = [
  { name: 'work_metrics', table: workMetrics },
  { name: 'growth_experiments', table: growthExperiments },
] as const;

/**
 * 事务内删除一本稿子的全部项目作用域数据，并写最小删除审计。
 * 跨 owner 删除（owner 不拥有该项目）返回 not-found，不做任何副作用。
 */
export async function deleteProjectCascade(ownerId: string, projectId: string): Promise<DeleteResult> {
  const [owned] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)))
    .limit(1);
  if (!owned) return { ok: false, reason: 'not-found' };

  // 运行中/待处理任务默认拒绝：避免后台继续往已删项目写数据。
  const running = await db
    .select({ id: agentTasks.id })
    .from(agentTasks)
    .where(and(
      eq(agentTasks.projectId, projectId),
      eq(agentTasks.ownerId, ownerId),
      inArray(agentTasks.status, ['running', 'pending']),
    ))
    .limit(1);
  if (running.length > 0) return { ok: false, reason: 'running-tasks' };

  // 作者级事件的最小审计：只清掉指向本项目对象的 source_ref，保留事件 id/类型/行为人/哈希。
  const projectSourceRefs = await confirmationSourceRefsInProjects(ownerId, [projectId]);

  return db.transaction(async (tx) => {
    const counts: Record<string, number> = {};

    // 间接归属：先取作品 id 集合，删 metrics/experiments，再删 works 本体。
    const workRows = await tx.select({ id: works.id }).from(works).where(eq(works.projectId, projectId));
    const workIds = workRows.map((w) => w.id);
    for (const { name, table } of WORK_CHILD_TABLES) {
      const rows = workIds.length > 0
        ? await tx.delete(table).where(inArray(table.workId, workIds)).returning()
        : [];
      counts[name] = rows.length;
    }
    counts.works = (await tx.delete(works).where(eq(works.projectId, projectId)).returning()).length;

    // P11.1 快照无 project_id，通过输出 id 间接清理；无输出实验快照保留。
    const outputRows = await tx.select({ id: writingOutputs.id }).from(writingOutputs).where(eq(writingOutputs.projectId, projectId));
    const outputIds = outputRows.map((o) => o.id);
    counts.resolved_profile_snapshots = outputIds.length > 0
      ? (await tx.delete(resolvedProfileSnapshots).where(inArray(resolvedProfileSnapshots.outputId, outputIds)).returning()).length
      : 0;

    // P11.4a：关系端点可能跨项目，先按端点反查所有相关边再清，杜绝悬空关系。
    const endpointRows = await tx.select({ relationId: relationEndpoints.relationId })
      .from(relationEndpoints)
      .where(and(
        eq(relationEndpoints.ownerId, ownerId),
        or(
          eq(relationEndpoints.projectId, projectId),
          eq(relationEndpoints.targetProjectId, projectId),
        )!,
      ));
    const projectCardIds = (await tx.select({ id: ideaCards.id })
      .from(ideaCards)
      .where(and(eq(ideaCards.ownerId, ownerId), eq(ideaCards.projectId, projectId))))
      .map((r) => r.id);
    const legacyFilters = [eq(ideaRelations.originProjectId, projectId)];
    if (projectCardIds.length > 0) {
      legacyFilters.push(
        inArray(ideaRelations.fromIdeaId, projectCardIds),
        inArray(ideaRelations.toIdeaId, projectCardIds),
      );
    }
    const legacyRows = await tx.select({ id: ideaRelations.id })
      .from(ideaRelations)
      .where(and(eq(ideaRelations.ownerId, ownerId), or(...legacyFilters)!));
    const relatedRelationIds = [...new Set([
      ...endpointRows.map((r) => r.relationId),
      ...legacyRows.map((r) => r.id),
    ])];
    counts.idea_relations_by_endpoint = relatedRelationIds.length > 0
      ? (await tx.delete(ideaRelations).where(and(
        eq(ideaRelations.ownerId, ownerId),
        inArray(ideaRelations.id, relatedRelationIds),
      )).returning({ id: ideaRelations.id })).length
      : 0;
    const endpointDeleteFilters = [
      eq(relationEndpoints.projectId, projectId),
      eq(relationEndpoints.targetProjectId, projectId),
    ];
    if (relatedRelationIds.length > 0) {
      endpointDeleteFilters.push(inArray(relationEndpoints.relationId, relatedRelationIds));
    }
    counts.relation_endpoints = (await tx.delete(relationEndpoints).where(and(
      eq(relationEndpoints.ownerId, ownerId),
      or(...endpointDeleteFilters)!,
    )).returning({ id: relationEndpoints.id })).length;
    counts.confirmation_events = (await tx.delete(confirmationEvents).where(and(
      eq(confirmationEvents.ownerId, ownerId),
      eq(confirmationEvents.projectId, projectId),
    )).returning({ id: confirmationEvents.id })).length;
    counts.confirmation_events_scrubbed = projectSourceRefs.length > 0
      ? (await tx.update(confirmationEvents)
        .set({ sourceRef: '' })
        .where(and(
          eq(confirmationEvents.ownerId, ownerId),
          isNull(confirmationEvents.projectId),
          inArray(confirmationEvents.sourceRef, projectSourceRefs),
        ))
        .returning({ id: confirmationEvents.id })).length
      : 0;

    // 直接 project_id 归属：先子后父，逐表删；returning() 无参返回整行，用行数计数兼容无 id 主键的表。
    for (const { name, table } of PROJECT_SCOPED_TABLES) {
      const rows = await tx.delete(table).where(eq(table.projectId, projectId)).returning();
      counts[name] = rows.length;
    }
    counts.idea_relations = (counts.idea_relations ?? 0) + counts.idea_relations_by_endpoint;

    // P10.3：偏好是作者级资产，删项目只清除项目级 scope，不删除偏好本身。
    // P11.4b：绑在被删输出上的偏好失去作用域目标，归档停用（不删行、不改状态以外的维度，
    // 避免与七维唯一索引冲突导致删除事务失败）。
    if (outputIds.length > 0) {
      const orphaned = await tx.update(stylePreferences)
        .set({ enabled: false, status: 'archived', updatedAt: new Date() })
        .where(and(
          eq(stylePreferences.ownerId, ownerId),
          inArray(stylePreferences.scopeOutputId, outputIds),
        ))
        .returning({ id: stylePreferences.id });
      counts.style_preferences_archived = orphaned.length;
    }
    const scopedPrefs = await tx.update(stylePreferences)
      .set({ scopeProjectId: null, updatedAt: new Date() })
      .where(and(eq(stylePreferences.ownerId, ownerId), eq(stylePreferences.scopeProjectId, projectId)))
      .returning({ id: stylePreferences.id });
    counts.style_preferences_unscoped = scopedPrefs.length;

    // 最后删项目本体。
    const deletedProjects = await tx
      .delete(projects)
      .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)))
      .returning({ id: projects.id });
    if (deletedProjects.length === 0) throw new Error('删除项目本体失败，已回滚');

    // 最小删除审计：只有元数据与行数，不含任何正文/密钥/Prompt。
    await tx.insert(projectDeletionEvents).values({
      ownerId,
      projectId,
      action: 'delete',
      reason: '',
      tableCounts: counts,
    });

    return { ok: true, tableCounts: counts };
  });
}

/** 归档：只写 archived_at，不删任何数据；跨 owner 返回 false。 */
export async function archiveProject(ownerId: string, projectId: string): Promise<boolean> {
  const rows = await db
    .update(projects)
    .set({ archivedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)))
    .returning({ id: projects.id });
  return rows.length > 0;
}
