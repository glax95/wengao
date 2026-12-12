import 'server-only';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  confirmationEvents,
  dailyEntries,
  dailyEntryAiRuns,
  dailyEntryEdits,
  dailyEntryRelations,
  habitActivities,
  ideaCards,
  ideaRelations,
  knowledgeSources,
  relationEndpoints,
  stylePreferences,
  topics,
  userSettings,
  weeklyReviews,
  writingOutputs,
} from '@/lib/db/schema';
import { assertIanaTimezone } from '@/lib/p13/shared';
import { isValidReminderTime } from '@/lib/p13/reminder';
import {
  OWNER_PROFILE_FORMAT,
  buildOwnerProfilePackage,
  ownerFingerprint,
  parseOwnerProfilePackage,
  summarizeOwnerProfilePayload,
  type OwnerProfileBuildResult,
  type OwnerProfileSummary,
} from '@/lib/asset-package/owner-profile';
import { ImportReportBuilder, type ImportReport } from '@/lib/asset-package/import-report';

/**
 * P11.6 作者个人资料包仓储：作者级资产的唯一读写入口。
 *
 * 纪律：
 * - 只读白名单列（偏好 / 关系 / 端点 / 确认事件引用），绝不读 llm_settings、知识源凭证、会话；
 * - 项目资产包默认不夹带全局偏好，这里也不会把项目作用域偏好当成作者资产带走；
 * - 导入默认只允许空账号（不覆盖已有数据），显式授权时才合并，冲突逐条写报告。
 */

export type OwnerProfileInventory = {
  globalPreferences: number;
  relations: number;
  endpoints: number;
  confirmationEvents: number;
  /** P13 日记资产盘点（作者包 v2）。 */
  dailyEntries: number;
  dailyRelations: number;
  habitActivities: number;
  weeklyReviews: number;
};

/** 作者级资产盘点：用于页面/API 说明「包里会有什么」。 */
export async function getOwnerProfileInventory(ownerId: string): Promise<OwnerProfileInventory> {
  const [prefs, relations, endpoints, events, entries, entryRelations, activities, reviews] = await Promise.all([
    db.select({ id: stylePreferences.id }).from(stylePreferences)
      .where(and(
        eq(stylePreferences.ownerId, ownerId),
        isNull(stylePreferences.scopeProjectId),
        isNull(stylePreferences.scopeOutputId),
      )),
    db.select({ id: ideaRelations.id }).from(ideaRelations).where(eq(ideaRelations.ownerId, ownerId)),
    db.select({ id: relationEndpoints.id }).from(relationEndpoints).where(eq(relationEndpoints.ownerId, ownerId)),
    db.select({ id: confirmationEvents.id }).from(confirmationEvents).where(eq(confirmationEvents.ownerId, ownerId)),
    db.select({ id: dailyEntries.id }).from(dailyEntries).where(eq(dailyEntries.ownerId, ownerId)),
    db.select({ id: dailyEntryRelations.id }).from(dailyEntryRelations).where(eq(dailyEntryRelations.ownerId, ownerId)),
    db.select({ id: habitActivities.id }).from(habitActivities).where(eq(habitActivities.ownerId, ownerId)),
    db.select({ id: weeklyReviews.id }).from(weeklyReviews).where(eq(weeklyReviews.ownerId, ownerId)),
  ]);
  return {
    globalPreferences: prefs.length,
    relations: relations.length,
    endpoints: endpoints.length,
    confirmationEvents: events.length,
    dailyEntries: entries.length,
    dailyRelations: entryRelations.length,
    habitActivities: activities.length,
    weeklyReviews: reviews.length,
  };
}

function globalPreferenceFilter(ownerId: string) {
  return and(
    eq(stylePreferences.ownerId, ownerId),
    isNull(stylePreferences.scopeProjectId),
    isNull(stylePreferences.scopeOutputId),
  );
}

/** 导出作者个人资料包：只含全局偏好、owner 级关系、端点与确认事件引用。 */
export async function exportOwnerProfilePackage(ownerId: string): Promise<OwnerProfileBuildResult> {
  const [preferences, relations, endpoints, events, entries, edits, entryRelations, activities, aiRuns, reviews, settings] = await Promise.all([
    db.select({
      id: stylePreferences.id,
      dimension: stylePreferences.dimension,
      mode: stylePreferences.mode,
      enabled: stylePreferences.enabled,
      value: stylePreferences.value,
      scopeProjectId: stylePreferences.scopeProjectId,
      scopeForm: stylePreferences.scopeForm,
      scopePurpose: stylePreferences.scopePurpose,
      scopeChannelFamily: stylePreferences.scopeChannelFamily,
      scopeOutputId: stylePreferences.scopeOutputId,
      status: stylePreferences.status,
      verifiedAt: stylePreferences.verifiedAt,
      updatedAt: stylePreferences.updatedAt,
    }).from(stylePreferences).where(globalPreferenceFilter(ownerId)),
    db.select().from(ideaRelations).where(eq(ideaRelations.ownerId, ownerId)),
    db.select().from(relationEndpoints).where(eq(relationEndpoints.ownerId, ownerId)),
    db.select({
      eventType: confirmationEvents.eventType,
      sourceRef: confirmationEvents.sourceRef,
      actor: confirmationEvents.actor,
      payloadHash: confirmationEvents.payloadHash,
      createdAt: confirmationEvents.createdAt,
      projectId: confirmationEvents.projectId,
    }).from(confirmationEvents).where(eq(confirmationEvents.ownerId, ownerId)),
    db.select().from(dailyEntries).where(eq(dailyEntries.ownerId, ownerId)),
    db.select().from(dailyEntryEdits).where(eq(dailyEntryEdits.ownerId, ownerId)),
    db.select().from(dailyEntryRelations).where(eq(dailyEntryRelations.ownerId, ownerId)),
    db.select().from(habitActivities).where(eq(habitActivities.ownerId, ownerId)),
    db.select().from(dailyEntryAiRuns).where(eq(dailyEntryAiRuns.ownerId, ownerId)),
    db.select().from(weeklyReviews).where(eq(weeklyReviews.ownerId, ownerId)),
    db.select().from(userSettings).where(eq(userSettings.ownerId, ownerId)).limit(1),
  ]);

  const relationIds = new Set(relations.map((row) => row.id));
  const relevantEndpoints = endpoints.filter((row) => relationIds.has(row.relationId));
  const asRows = (rows: unknown) => rows as Record<string, unknown>[];

  return buildOwnerProfilePackage({
    preferences: asRows(preferences),
    relations: asRows(relations),
    endpoints: asRows(relevantEndpoints),
    confirmationRefs: asRows(events),
    dailyEntries: asRows(entries),
    dailyEntryEdits: asRows(edits),
    dailyEntryRelations: asRows(entryRelations),
    habitActivities: asRows(activities),
    dailyEntryAiRuns: asRows(aiRuns),
    weeklyReviews: asRows(reviews),
    userSettings: asRows(settings),
    ownerFingerprint: ownerFingerprint(ownerId),
  });
}

export type OwnerProfileImportResult =
  | {
    ok: true;
    report: ImportReport;
    summary: OwnerProfileSummary;
    imported: {
      preferences: number; relations: number; endpoints: number;
      dailyEntries: number; weeklyReviews: number; habitActivities: number;
    };
  }
  | { ok: false; reason: string };

/**
 * 导入作者个人资料包。
 * - authorized=false（默认）：只允许导入到空账号；已有偏好或关系直接拒绝，避免覆盖。
 * - authorized=true：合并模式，只补缺口，冲突逐条写报告，绝不更新既有行。
 */
export async function importOwnerProfilePackage(
  ownerId: string,
  archive: Buffer,
  options: { authorized?: boolean } = {},
): Promise<OwnerProfileImportResult> {
  const parsed = parseOwnerProfilePackage(archive);
  if (!parsed.ok) return parsed;

  const authorized = options.authorized === true;
  const inventory = await getOwnerProfileInventory(ownerId);
  if (!authorized && (
    inventory.globalPreferences > 0 || inventory.relations > 0 || inventory.dailyEntries > 0
  )) {
    return {
      ok: false,
      reason: '作者资料包只能导入空账号：本账号已有偏好、思想关系或每日记录，不覆盖；如需合并请显式授权',
    };
  }

  const sections = parsed.sections;
  const preferences = sections.style_preferences ?? [];
  const relations = sections.idea_relations ?? [];
  const endpoints = sections.relation_endpoints ?? [];
  const refs = sections.confirmation_event_refs ?? [];
  const entryRows = sections.daily_entries ?? [];
  const editRows = sections.daily_entry_edits ?? [];
  const entryRelationRows = sections.daily_entry_relations ?? [];
  const activityRows = sections.habit_activities ?? [];
  const aiRunRows = sections.daily_entry_ai_runs ?? [];
  const reviewRows = sections.weekly_reviews ?? [];
  const settingsRows = sections.user_settings ?? [];
  const summary = summarizeOwnerProfilePayload(sections);

  return db.transaction(async (tx) => {
    const report = new ImportReportBuilder(OWNER_PROFILE_FORMAT, parsed.version);
    const stats = {
      style_preferences: { exported: preferences.length, imported: 0, skipped: 0 },
      idea_relations: { exported: relations.length, imported: 0, skipped: 0 },
      relation_endpoints: { exported: endpoints.length, imported: 0, skipped: 0 },
      confirmation_event_refs: { exported: refs.length, imported: 0, skipped: 0 },
      daily_entries: { exported: entryRows.length, imported: 0, skipped: 0 },
      daily_entry_edits: { exported: editRows.length, imported: 0, skipped: 0 },
      daily_entry_relations: { exported: entryRelationRows.length, imported: 0, skipped: 0 },
      habit_activities: { exported: activityRows.length, imported: 0, skipped: 0 },
      daily_entry_ai_runs: { exported: aiRunRows.length, imported: 0, skipped: 0 },
      weekly_reviews: { exported: reviewRows.length, imported: 0, skipped: 0 },
      user_settings: { exported: settingsRows.length, imported: 0, skipped: 0 },
    };
    // 已有全局偏好：按 维度+形态+目的+渠道 判定冲突，不覆盖。
    const existing = await tx.select({
      dimension: stylePreferences.dimension,
      scopeForm: stylePreferences.scopeForm,
      scopePurpose: stylePreferences.scopePurpose,
      scopeChannelFamily: stylePreferences.scopeChannelFamily,
    }).from(stylePreferences).where(globalPreferenceFilter(ownerId));
    const existingKeys = new Set(existing.map((row) =>
      [row.dimension, row.scopeForm ?? '', row.scopePurpose ?? '', row.scopeChannelFamily ?? ''].join('|')));

    for (const row of preferences) {
      const dimension = String(row.dimension ?? '');
      if (!dimension) {
        report.unmapped('style_preferences', dimension, '缺少维度，未导入');
        stats.style_preferences.skipped += 1;
        continue;
      }
      if (row.scopeProjectId || row.scopeOutputId) {
        report.conflict(`偏好 ${dimension} 带项目/输出作用域，属项目资产，作者资料包不接收`);
        stats.style_preferences.skipped += 1;
        continue;
      }
      const key = [dimension, String(row.scopeForm ?? ''), String(row.scopePurpose ?? ''), String(row.scopeChannelFamily ?? '')].join('|');
      if (existingKeys.has(key)) {
        report.conflict(`偏好 ${dimension}（${key}）已存在，未覆盖`);
        stats.style_preferences.skipped += 1;
        continue;
      }
      const [inserted] = await tx.insert(stylePreferences).values({
        ownerId,
        dimension,
        mode: String(row.mode ?? 'suggested'),
        enabled: row.enabled === undefined ? true : Boolean(row.enabled),
        value: (row.value as never) ?? {},
        scopeProjectId: null,
        scopeForm: typeof row.scopeForm === 'string' ? row.scopeForm : null,
        scopePurpose: typeof row.scopePurpose === 'string' ? row.scopePurpose : null,
        scopeChannelFamily: typeof row.scopeChannelFamily === 'string' ? row.scopeChannelFamily : null,
        scopeOutputId: null,
        status: String(row.status ?? 'preferred'),
        verifiedAt: typeof row.verifiedAt === 'string' ? new Date(row.verifiedAt) : null,
      }).onConflictDoNothing().returning({ id: stylePreferences.id });
      if (inserted) {
        stats.style_preferences.imported += 1;
        existingKeys.add(key);
      } else {
        report.conflict(`偏好 ${dimension} 写入冲突，未覆盖`);
        stats.style_preferences.skipped += 1;
      }
    }

    // 关系：两端思想卡必须在本账号已存在，否则只留报告，不制造悬空边。
    const cardIds = new Set(
      (await tx.select({ id: ideaCards.id }).from(ideaCards).where(eq(ideaCards.ownerId, ownerId)))
        .map((row) => row.id),
    );
    const relationMap = new Map<string, string>();
    for (const row of relations) {
      const sourceId = String(row.id ?? 'idea_relations');
      const from = typeof row.fromIdeaId === 'string' ? row.fromIdeaId : '';
      const to = typeof row.toIdeaId === 'string' ? row.toIdeaId : '';
      if (!cardIds.has(from) || !cardIds.has(to)) {
        report.unmapped('idea_relations', sourceId, '两端思想卡不在本账号，关系未导入（保留在报告中）');
        stats.idea_relations.skipped += 1;
        continue;
      }
      if (from === to) {
        report.unmapped('idea_relations', sourceId, '两端是同一张思想卡，关系未导入');
        stats.idea_relations.skipped += 1;
        continue;
      }
      // 关系是作者级资产：只借用本账号已有卡片所属项目作为创建场景，不凭空造项目。
      const sceneProjectId = await projectOfCard(tx, from);
      if (!sceneProjectId) {
        report.unmapped('idea_relations', sourceId, '思想卡缺少所属项目，关系未导入');
        stats.idea_relations.skipped += 1;
        continue;
      }
      const [created] = await tx.insert(ideaRelations).values({
        ownerId,
        projectId: sceneProjectId,
        fromIdeaId: from,
        toIdeaId: to,
        relationType: String(row.relationType ?? 'related_to'),
        source: String(row.source ?? 'author'),
        status: String(row.status ?? 'pending'),
        reason: String(row.reason ?? ''),
        confirmedRef: String(row.confirmedRef ?? ''),
        turnId: null,
        relationSemantic: String(row.relationSemantic ?? 'general'),
        originProjectId: null,
      }).returning({ id: ideaRelations.id });
      if (created) {
        if (typeof row.id === 'string') relationMap.set(row.id, created.id);
        stats.idea_relations.imported += 1;
      } else {
        stats.idea_relations.skipped += 1;
      }
    }

    // 端点：仅对成功导入的关系重建，目标对象不在本账号的写进报告。
    for (const row of endpoints) {
      const relationId = typeof row.relationId === 'string' ? relationMap.get(row.relationId) : undefined;
      const sourceId = String(row.id ?? 'relation_endpoints');
      if (!relationId) {
        report.unmapped('relation_endpoints', sourceId, '所属关系未导入');
        stats.relation_endpoints.skipped += 1;
        continue;
      }
      const targetKind = String(row.targetKind ?? 'idea_card');
      const targetId = String(row.targetId ?? '');
      if (targetKind !== 'idea_card' || !cardIds.has(targetId)) {
        report.unmapped('relation_endpoints', sourceId, `端点目标 ${targetKind} 不在本账号，未重建端点`);
        stats.relation_endpoints.skipped += 1;
        continue;
      }
      const projectId = await projectOfCard(tx, targetId);
      if (!projectId) {
        report.unmapped('relation_endpoints', sourceId, '端点目标缺少所属项目，未重建端点');
        stats.relation_endpoints.skipped += 1;
        continue;
      }
      // 关系写入时触发器已补齐默认思想卡端点：已存在即视为端点到位，不重复插入。
      const [existingEndpoint] = await tx.select({ id: relationEndpoints.id }).from(relationEndpoints)
        .where(and(
          eq(relationEndpoints.relationId, relationId),
          eq(relationEndpoints.side, String(row.side ?? 'from')),
        )).limit(1);
      if (existingEndpoint) {
        stats.relation_endpoints.imported += 1;
        continue;
      }
      const [inserted] = await tx.insert(relationEndpoints).values({
        ownerId,
        projectId,
        relationId,
        side: String(row.side ?? 'from'),
        targetKind,
        targetId,
        targetProjectId: projectId,
        sourceRef: String(row.sourceRef ?? ''),
        versionId: null,
        contentHash: String(row.contentHash ?? ''),
        offset: typeof row.offset === 'number' ? row.offset : null,
        length: typeof row.length === 'number' ? row.length : null,
        snapshotText: String(row.snapshotText ?? ''),
      }).onConflictDoNothing().returning({ id: relationEndpoints.id });
      if (inserted) stats.relation_endpoints.imported += 1;
      else stats.relation_endpoints.skipped += 1;
    }

    /* ---------- P13.7：作者包 v2 的日记资产，按 requestKey 幂等回灌 ---------- */
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const entryMap = new Map<string, string>();
    const reviewMap = new Map<string, string>();
    const entryRequestKeys = new Set(
      (await tx.select({ requestKey: dailyEntries.requestKey }).from(dailyEntries)
        .where(eq(dailyEntries.ownerId, ownerId))).map((row) => row.requestKey),
    );
    const dateOf = (value: unknown, fallback: string): string =>
      typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : fallback;
    const instantOf = (value: unknown): Date | null =>
      typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? new Date(value) : null;
    const remapEntryIds = (value: unknown): string[] =>
      (Array.isArray(value) ? value : [])
        .map((id) => (typeof id === 'string' ? entryMap.get(id) : undefined))
        .filter((id): id is string => Boolean(id));
    const remapHighlights = (value: unknown): unknown[] =>
      (Array.isArray(value) ? value : []).map((raw) => {
        const item = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
        return { ...item, sourceEntryIds: remapEntryIds(item.sourceEntryIds) };
      });

    // 1) 每日记录：requestKey 是业务幂等键；重名跳过，不覆盖原文。
    for (const row of entryRows) {
      const sourceId = String(row.id ?? '');
      const requestKey = String(row.requestKey ?? '');
      const localDate = dateOf(row.localDate, '');
      const rawInput = String(row.rawInput ?? '');
      const currentText = String(row.currentText ?? '');
      if (!requestKey || !localDate || !rawInput || !currentText) {
        report.unmapped('daily_entries', sourceId || requestKey, '缺少原文/记录日期/幂等键，未导入');
        stats.daily_entries.skipped += 1;
        continue;
      }
      if (entryRequestKeys.has(requestKey)) {
        report.conflict(`每日记录 ${requestKey} 已存在，未覆盖原文`);
        stats.daily_entries.skipped += 1;
        continue;
      }
      const [created] = await tx.insert(dailyEntries).values({
        ownerId,
        requestKey,
        rawInput,
        currentText,
        timezoneLabel: String(row.timezoneLabel ?? 'Asia/Shanghai'),
        localDate,
        backfilled: Boolean(row.backfilled),
        entryType: String(row.entryType ?? ''),
        deletedAt: instantOf(row.deletedAt),
        createdAt: instantOf(row.createdAt) ?? new Date(),
        updatedAt: instantOf(row.updatedAt) ?? new Date(),
      }).onConflictDoNothing().returning({ id: dailyEntries.id });
      if (created) {
        entryMap.set(sourceId, created.id);
        entryRequestKeys.add(requestKey);
        stats.daily_entries.imported += 1;
      } else {
        stats.daily_entries.skipped += 1;
      }
    }

    // 2) 周回顾：requestKey 幂等，来源 ID 重映射到新账号的真实记录。
    const reviewKeys = new Set(
      (await tx.select({ requestKey: weeklyReviews.requestKey }).from(weeklyReviews)
        .where(eq(weeklyReviews.ownerId, ownerId))).map((row) => row.requestKey),
    );
    for (const row of reviewRows) {
      const sourceId = String(row.id ?? '');
      const requestKey = String(row.requestKey ?? '');
      if (!requestKey || reviewKeys.has(requestKey)) {
        report.conflict(`周回顾 ${requestKey || sourceId} 已存在或缺少幂等键，未重复生成`);
        stats.weekly_reviews.skipped += 1;
        continue;
      }
      const [created] = await tx.insert(weeklyReviews).values({
        ownerId,
        requestKey,
        weekStart: dateOf(row.weekStart, ''),
        weekEnd: dateOf(row.weekEnd, ''),
        version: typeof row.version === 'number' ? row.version : 1,
        highlights: remapHighlights(row.highlights),
        sourceEntryIds: remapEntryIds(row.sourceEntryIds),
        insufficient: Boolean(row.insufficient),
        sourceKind: String(row.sourceKind ?? 'deterministic'),
        promptVersion: String(row.promptVersion ?? ''),
        modelName: String(row.modelName ?? ''),
        createdAt: instantOf(row.createdAt) ?? new Date(),
      }).onConflictDoNothing().returning({ id: weeklyReviews.id });
      if (created) {
        reviewMap.set(sourceId, created.id);
        reviewKeys.add(requestKey);
        stats.weekly_reviews.imported += 1;
      } else {
        stats.weekly_reviews.skipped += 1;
      }
    }

    // 3) 编辑历史 / AI 派生：只跟随成功导入的记录，source 状态与模型名原样保留。
    for (const row of editRows) {
      const entryId = entryMap.get(String(row.entryId ?? ''));
      const textSnapshot = String(row.textSnapshot ?? '');
      if (!entryId || !textSnapshot) {
        report.unmapped('daily_entry_edits', String(row.id ?? ''), '所属记录未导入或缺少快照');
        stats.daily_entry_edits.skipped += 1;
        continue;
      }
      const [created] = await tx.insert(dailyEntryEdits).values({
        ownerId, entryId, textSnapshot, editedAt: instantOf(row.editedAt) ?? new Date(),
      }).onConflictDoNothing().returning({ id: dailyEntryEdits.id });
      if (created) stats.daily_entry_edits.imported += 1;
      else stats.daily_entry_edits.skipped += 1;
    }
    for (const row of aiRunRows) {
      const entryId = entryMap.get(String(row.entryId ?? ''));
      if (!entryId) {
        report.unmapped('daily_entry_ai_runs', String(row.id ?? ''), '所属记录未导入');
        stats.daily_entry_ai_runs.skipped += 1;
        continue;
      }
      const [created] = await tx.insert(dailyEntryAiRuns).values({
        ownerId, entryId,
        status: String(row.status ?? 'done'),
        summary: String(row.summary ?? ''),
        inferredType: String(row.inferredType ?? ''),
        suggestions: Array.isArray(row.suggestions) ? row.suggestions : [],
        sourceKind: String(row.sourceKind ?? 'deterministic'),
        promptVersion: String(row.promptVersion ?? ''),
        modelName: String(row.modelName ?? ''),
        errorKind: String(row.errorKind ?? ''),
        createdAt: instantOf(row.createdAt) ?? new Date(),
      }).onConflictDoNothing().returning({ id: dailyEntryAiRuns.id });
      if (created) stats.daily_entry_ai_runs.imported += 1;
      else stats.daily_entry_ai_runs.skipped += 1;
    }

    // 4) 活动事件：entry_created 必须指向已导入记录；写作事件目标不在本账号则只写报告。
    const targetExists = async (kind: string, id: string): Promise<boolean> => {
      if (kind === 'daily_entry') return entryMap.has(id);
      if (kind === 'weekly_review') return reviewMap.has(id);
      if (!UUID.test(id)) return false;
      const table = kind === 'topic' ? topics
        : kind === 'idea_card' ? ideaCards
          : kind === 'writing_task' ? writingOutputs
            : kind === 'knowledge_source' ? knowledgeSources : null;
      if (!table) return false;
      const rows = await tx.select({ id: table.id }).from(table)
        .where(and(eq(table.ownerId, ownerId), eq(table.id, id))).limit(1);
      return rows.length > 0;
    };
    for (const row of activityRows) {
      const rawTarget = String(row.targetId ?? '');
      const targetKind = String(row.targetKind ?? '');
      const activityType = String(row.activityType ?? '');
      const entryId = entryMap.get(String(row.entryId ?? ''));
      const targetId = activityType === 'entry_created' ? entryId
        : targetKind === 'weekly_review' ? reviewMap.get(rawTarget)
          : rawTarget;
      if (activityType === 'entry_created' && !entryId) {
        report.unmapped('habit_activities', rawTarget, '所属每日记录未导入，活动不重建');
        stats.habit_activities.skipped += 1;
        continue;
      }
      if (targetId && !(await hasUuidTarget(targetId))) {
        report.unmapped('habit_activities', targetId, '目标对象不在本账号，活动不重建');
        stats.habit_activities.skipped += 1;
        continue;
      }
      const [created] = await tx.insert(habitActivities).values({
        ownerId,
        activityType,
        entryId: entryId ?? null,
        targetKind,
        targetId: targetId ?? null,
        localDate: dateOf(row.localDate, ''),
        timezoneLabel: String(row.timezoneLabel ?? 'Asia/Shanghai'),
        createdAt: instantOf(row.createdAt) ?? new Date(),
      }).onConflictDoNothing().returning({ id: habitActivities.id });
      if (created) stats.habit_activities.imported += 1;
      else stats.habit_activities.skipped += 1;
    }
    async function hasUuidTarget(id: string): Promise<boolean> {
      return targetExists('topic', id) || targetExists('idea_card', id)
        || targetExists('writing_task', id) || targetExists('knowledge_source', id);
    }

    // 5) 显式关联：只有两端都在本账号才重建，避免悬空引用。
    for (const row of entryRelationRows) {
      const entryId = entryMap.get(String(row.entryId ?? ''));
      const targetKind = String(row.targetKind ?? '');
      const targetId = String(row.targetId ?? '');
      if (!entryId || !(await targetExists(targetKind, targetId))) {
        report.unmapped('daily_entry_relations', targetId || String(row.id ?? ''), '两端对象不在本账号，关联未重建');
        stats.daily_entry_relations.skipped += 1;
        continue;
      }
      const [created] = await tx.insert(dailyEntryRelations).values({
        ownerId, entryId, targetKind, targetId,
        relationNote: String(row.relationNote ?? ''),
        createdAt: instantOf(row.createdAt) ?? new Date(),
      }).onConflictDoNothing().returning({ id: dailyEntryRelations.id });
      if (created) stats.daily_entry_relations.imported += 1;
      else stats.daily_entry_relations.skipped += 1;
    }

    // 6) 时区与提醒设置：空账号才写入，显式授权渠道原样保留，关闭态不隐式开启。
    const setting = settingsRows[0];
    if (setting) {
      try {
        assertIanaTimezone(String(setting.timezone ?? 'Asia/Shanghai'));
        const time = String(setting.reminderTime ?? '20:00');
        if (!isValidReminderTime(time)) throw new Error('提醒时间格式不合法');
        const [created] = await tx.insert(userSettings).values({
          ownerId,
          timezone: String(setting.timezone),
          reminderEnabled: Boolean(setting.reminderEnabled),
          reminderTime: time,
          reminderChannel: ['in_app', ''].includes(String(setting.reminderChannel ?? ''))
            ? String(setting.reminderChannel ?? '') : '',
          reminderPausedUntil: instantOf(setting.reminderPausedUntil),
        }).onConflictDoNothing().returning({ id: userSettings.ownerId });
        if (created) stats.user_settings.imported += 1;
        else stats.user_settings.skipped += 1;
      } catch {
        report.unmapped('user_settings', ownerId, '包内时区或提醒时间非法，设置未导入');
        stats.user_settings.skipped += 1;
      }
    }
    report.note('每日记录的原文与编辑历史按 requestKey 幂等回灌；目标对象不在本账号的关联/活动只写报告，不制造悬空引用');

    // 确认事件只作为引用审计：不重建事件，避免伪造「作者确认」。
    if (refs.length > 0) {
      report.note(`确认事件引用 ${refs.length} 条只作审计线索，不重建事件；确认态需作者在新账号重新操作`);
    }
    report.section('style_preferences', stats.style_preferences.exported, stats.style_preferences.imported, stats.style_preferences.skipped);
    report.section('idea_relations', stats.idea_relations.exported, stats.idea_relations.imported, stats.idea_relations.skipped);
    report.section('relation_endpoints', stats.relation_endpoints.exported, stats.relation_endpoints.imported, stats.relation_endpoints.skipped);
    report.section('confirmation_event_refs', stats.confirmation_event_refs.exported, 0, stats.confirmation_event_refs.exported);
    for (const name of [
      'daily_entries', 'daily_entry_edits', 'daily_entry_relations', 'habit_activities',
      'daily_entry_ai_runs', 'weekly_reviews', 'user_settings',
    ] as const) {
      const item = stats[name];
      report.section(name, item.exported, item.imported, item.skipped);
    }
    report.note('作者资料包不含任何密钥/凭证/会话，导入后 LLM Key 与知识源凭证需重新配置');
    if (stats.style_preferences.skipped > 0 || stats.idea_relations.skipped > 0) {
      report.conflict('部分条目未导入，逐条见上方 ID 未映射与冲突说明');
    }

    return {
      ok: true as const,
      report: report.finish(null),
      summary,
      imported: {
        preferences: stats.style_preferences.imported,
        relations: stats.idea_relations.imported,
        endpoints: stats.relation_endpoints.imported,
        dailyEntries: stats.daily_entries.imported,
        weeklyReviews: stats.weekly_reviews.imported,
        habitActivities: stats.habit_activities.imported,
      },
    };
  });
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function projectOfCard(tx: Tx, cardId: string): Promise<string | null> {
  const [card] = await tx.select({ projectId: ideaCards.projectId }).from(ideaCards)
    .where(eq(ideaCards.id, cardId)).limit(1);
  return card?.projectId ?? null;
}

/** 关系端点的目标项目（供页面展示）；批量查询避免 N+1。 */
export async function listOwnerEndpointTargetProjects(ownerId: string, targetIds: string[]): Promise<Record<string, string>> {
  if (targetIds.length === 0) return {};
  const rows = await db.select({ id: ideaCards.id, projectId: ideaCards.projectId }).from(ideaCards)
    .where(and(eq(ideaCards.ownerId, ownerId), inArray(ideaCards.id, targetIds)));
  return Object.fromEntries(rows.map((row) => [row.id, row.projectId]));
}
