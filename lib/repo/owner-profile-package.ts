import 'server-only';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  confirmationEvents,
  ideaCards,
  ideaRelations,
  relationEndpoints,
  stylePreferences,
} from '@/lib/db/schema';
import {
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
};

/** 作者级资产盘点：用于页面/API 说明「包里会有什么」。 */
export async function getOwnerProfileInventory(ownerId: string): Promise<OwnerProfileInventory> {
  const [prefs, relations, endpoints, events] = await Promise.all([
    db.select({ id: stylePreferences.id }).from(stylePreferences)
      .where(and(
        eq(stylePreferences.ownerId, ownerId),
        isNull(stylePreferences.scopeProjectId),
        isNull(stylePreferences.scopeOutputId),
      )),
    db.select({ id: ideaRelations.id }).from(ideaRelations).where(eq(ideaRelations.ownerId, ownerId)),
    db.select({ id: relationEndpoints.id }).from(relationEndpoints).where(eq(relationEndpoints.ownerId, ownerId)),
    db.select({ id: confirmationEvents.id }).from(confirmationEvents).where(eq(confirmationEvents.ownerId, ownerId)),
  ]);
  return {
    globalPreferences: prefs.length,
    relations: relations.length,
    endpoints: endpoints.length,
    confirmationEvents: events.length,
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
  const [preferences, relations, endpoints, events] = await Promise.all([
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
  ]);

  const relationIds = new Set(relations.map((row) => row.id));
  const relevantEndpoints = endpoints.filter((row) => relationIds.has(row.relationId));

  return buildOwnerProfilePackage({
    preferences: preferences as unknown as Record<string, unknown>[],
    relations: relations as unknown as Record<string, unknown>[],
    endpoints: relevantEndpoints as unknown as Record<string, unknown>[],
    confirmationRefs: events as unknown as Record<string, unknown>[],
    ownerFingerprint: ownerFingerprint(ownerId),
  });
}

export type OwnerProfileImportResult =
  | {
    ok: true;
    report: ImportReport;
    summary: OwnerProfileSummary;
    imported: { preferences: number; relations: number; endpoints: number };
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
  if (!authorized && (inventory.globalPreferences > 0 || inventory.relations > 0)) {
    return {
      ok: false,
      reason: '作者资料包只能导入空账号：本账号已有偏好或思想关系，不覆盖；如需合并请显式授权',
    };
  }

  const sections = parsed.sections;
  const preferences = sections.style_preferences ?? [];
  const relations = sections.idea_relations ?? [];
  const endpoints = sections.relation_endpoints ?? [];
  const refs = sections.confirmation_event_refs ?? [];
  const summary = summarizeOwnerProfilePayload(sections);

  return db.transaction(async (tx) => {
    const report = new ImportReportBuilder('wengao-owner-profile-v1', parsed.version);
    const stats = {
      style_preferences: { exported: preferences.length, imported: 0, skipped: 0 },
      idea_relations: { exported: relations.length, imported: 0, skipped: 0 },
      relation_endpoints: { exported: endpoints.length, imported: 0, skipped: 0 },
      confirmation_event_refs: { exported: refs.length, imported: 0, skipped: 0 },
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

    // 确认事件只作为引用审计：不重建事件，避免伪造「作者确认」。
    if (refs.length > 0) {
      report.note(`确认事件引用 ${refs.length} 条只作审计线索，不重建事件；确认态需作者在新账号重新操作`);
    }
    report.section('style_preferences', stats.style_preferences.exported, stats.style_preferences.imported, stats.style_preferences.skipped);
    report.section('idea_relations', stats.idea_relations.exported, stats.idea_relations.imported, stats.idea_relations.skipped);
    report.section('relation_endpoints', stats.relation_endpoints.exported, stats.relation_endpoints.imported, stats.relation_endpoints.skipped);
    report.section('confirmation_event_refs', stats.confirmation_event_refs.exported, 0, stats.confirmation_event_refs.exported);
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
