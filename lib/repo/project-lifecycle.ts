import 'server-only';
import { and, eq, inArray } from 'drizzle-orm';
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
  chapterVersions,
  chapters,
  draftAdoptions,
  growthExperiments,
  ideaCards,
  ideaRelations,
  interviews,
  llmCalls,
  messages,
  outlineProposals,
  projectDeletionEvents,
  projectFirstRuns,
  projectRevisions,
  projectRules,
  projects,
  ruleJudgments,
  rulePreferences,
  styleFeedback,
  stylePreferences,
  workMetrics,
  works,
  writingContextSnapshots,
} from '@/lib/db/schema';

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

    // 直接 project_id 归属：先子后父，逐表删；returning() 无参返回整行，用行数计数兼容无 id 主键的表。
    for (const { name, table } of PROJECT_SCOPED_TABLES) {
      const rows = await tx.delete(table).where(eq(table.projectId, projectId)).returning();
      counts[name] = rows.length;
    }

    // P10.3：偏好是作者级资产，删项目只清除项目级 scope，不删除偏好本身。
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
