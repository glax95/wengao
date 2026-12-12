import 'server-only';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  styleFeedback,
  stylePreferences,
  writingOutputs,
  type StyleFeedbackRow,
  type StylePreferenceRow,
} from '@/lib/db/schema';
import { assertOwnsProject } from '@/lib/repo/writing';
import {
  PREFERENCE_DIMENSIONS,
  PREFERENCE_STATUSES,
  type PreferenceMode,
  type PreferenceStatus,
} from '@/lib/style/preferences';
import { scopeValidationError } from '@/lib/p11/preference-scope';

/**
 * P10.3 偏好仓储：偏好是作者级资产，项目级 scope 删除项目时只清空不删行；
 * 反馈只写行为记录，绝不自动转成偏好。
 *
 * P11.4b：支持 全局/形态/目的/渠道/单一输出 六个作用域维度与 启用/停用/归档 状态；
 * 写入口一律 ON CONFLICT（七维 COALESCE 唯一索引）upsert，并发不会写出两行。
 */

export type ListPreferenceOptions = {
  /** 只看某状态；缺省返回全部（管理页需要看到已停用/已归档） */
  status?: PreferenceStatus;
  includeArchived?: boolean;
};

export async function listStylePreferences(
  ownerId: string,
  projectId: string,
  options: ListPreferenceOptions = {},
): Promise<StylePreferenceRow[]> {
  const filters = [
    eq(stylePreferences.ownerId, ownerId),
    or(isNull(stylePreferences.scopeProjectId), eq(stylePreferences.scopeProjectId, projectId)),
  ];
  if (options.status) filters.push(eq(stylePreferences.status, options.status));
  else if (!options.includeArchived) filters.push(sql`${stylePreferences.status} <> 'archived'`);
  return db.select().from(stylePreferences).where(and(...filters));
}

export type SetPreferenceInput = {
  ownerId: string;
  dimension: string;
  mode: PreferenceMode;
  enabled: boolean;
  value: Record<string, unknown>;
  projectId?: string;
  /** P11.4b 多维作用域；留空表示该维度为全局 */
  scopeForm?: string;
  scopePurpose?: string;
  scopeChannelFamily?: string;
  scopeOutputId?: string;
  status?: PreferenceStatus;
  /** 作者确认凭据（确认事件 id），只作审计，不代替作者操作 */
  sourceEventId?: string;
};

const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

/** 单一输出作用域必须属于本人，且与项目 scope 一致，防止拿别人的输出挂偏好。 */
async function assertOutputScope(ownerId: string, outputId: string, projectId?: string): Promise<void> {
  const [output] = await db.select({ id: writingOutputs.id, projectId: writingOutputs.projectId })
    .from(writingOutputs)
    .where(and(eq(writingOutputs.id, outputId), eq(writingOutputs.ownerId, ownerId)))
    .limit(1);
  if (!output) throw new Error('找不到该写作输出，拒绝写入偏好');
  if (projectId && output.projectId !== projectId) throw new Error('输出与项目不一致，拒绝写入偏好');
}

/** 作者确认/修改/停用偏好；同 owner+维度+scope 唯一，并发 upsert 只留一行。 */
export async function setStylePreference(input: SetPreferenceInput): Promise<StylePreferenceRow> {
  if (!(PREFERENCE_DIMENSIONS as readonly string[]).includes(input.dimension)) {
    throw new Error('不支持的偏好维度');
  }
  if (!['observed', 'preferred', 'suggested'].includes(input.mode)) throw new Error('不支持的偏好来源');
  const status: PreferenceStatus = input.status ?? 'preferred';
  if (!(PREFERENCE_STATUSES as readonly string[]).includes(status)) throw new Error('不支持的偏好状态');

  const scope = {
    projectId: input.projectId ?? null,
    scopeForm: input.scopeForm ?? null,
    scopePurpose: input.scopePurpose ?? null,
    scopeChannelFamily: input.scopeChannelFamily ?? null,
    scopeOutputId: input.scopeOutputId ?? null,
  };
  const scopeError = scopeValidationError(scope);
  if (scopeError) throw new Error(scopeError);
  if (input.projectId && !(await assertOwnsProject(input.ownerId, input.projectId))) {
    throw new Error('找不到这本稿子');
  }
  if (scope.scopeOutputId) await assertOutputScope(input.ownerId, scope.scopeOutputId, input.projectId);
  // 只有启用中的偏好才算「作者已确认」；停用/归档强制 enabled=false，避免状态与开关打架。
  const enabled = status === 'preferred' ? input.enabled : false;

  // 七维 COALESCE 唯一索引：并发点击同一维度/作用域只保留一行，靠 ON CONFLICT 原子 upsert。
  // 索引是表达式索引，drizzle 的 target 只接受列，这里用等价原生 SQL，表达式与索引逐项对齐。
  const verifiedAt = status === 'preferred' ? new Date() : null;
  const result = await db.execute(sql`
    insert into style_preferences (
      owner_id, dimension, mode, enabled, value,
      scope_project_id, scope_form, scope_purpose, scope_channel_family, scope_output_id,
      status, source_event_id, verified_at
    ) values (
      ${input.ownerId}, ${input.dimension}, ${input.mode}, ${enabled}, ${JSON.stringify(input.value)}::jsonb,
      ${scope.projectId}, ${scope.scopeForm}, ${scope.scopePurpose}, ${scope.scopeChannelFamily}, ${scope.scopeOutputId},
      ${status}, ${input.sourceEventId ?? null}, ${verifiedAt}
    )
    on conflict (
      owner_id, dimension,
      coalesce(scope_project_id, '${sql.raw(ZERO_UUID)}'::uuid),
      coalesce(scope_form, ''),
      coalesce(scope_purpose, ''),
      coalesce(scope_channel_family, ''),
      coalesce(scope_output_id, '${sql.raw(ZERO_UUID)}'::uuid)
    ) do update set
      mode = excluded.mode,
      enabled = excluded.enabled,
      value = excluded.value,
      status = excluded.status,
      source_event_id = excluded.source_event_id,
      verified_at = excluded.verified_at,
      updated_at = now()
    returning *
  `);
  const row = result.rows[0] as unknown as StylePreferenceRow | undefined;
  if (!row) throw new Error('偏好写入失败');
  return row;
}

/** 关闭偏好（停用，保留历史不删除）；跨 owner 返回 false。 */
export async function disableStylePreference(ownerId: string, preferenceId: string): Promise<boolean> {
  const rows = await db.update(stylePreferences)
    .set({ enabled: false, status: 'disabled', updatedAt: new Date() })
    .where(and(eq(stylePreferences.id, preferenceId), eq(stylePreferences.ownerId, ownerId)))
    .returning({ id: stylePreferences.id });
  return rows.length > 0;
}

/** 归档偏好：不再进 Prompt，也不再出现在默认管理列表；跨 owner 返回 false。 */
export async function archiveStylePreference(ownerId: string, preferenceId: string): Promise<boolean> {
  const rows = await db.update(stylePreferences)
    .set({ enabled: false, status: 'archived', updatedAt: new Date() })
    .where(and(eq(stylePreferences.id, preferenceId), eq(stylePreferences.ownerId, ownerId)))
    .returning({ id: stylePreferences.id });
  return rows.length > 0;
}

/** 作者重新启用一条偏好：只有本人操作才生效。 */
export async function enableStylePreference(ownerId: string, preferenceId: string): Promise<boolean> {
  const rows = await db.update(stylePreferences)
    .set({ enabled: true, status: 'preferred', verifiedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(stylePreferences.id, preferenceId), eq(stylePreferences.ownerId, ownerId)))
    .returning({ id: stylePreferences.id });
  return rows.length > 0;
}

export type RecordFeedbackInput = {
  ownerId: string;
  projectId: string;
  chapterId?: string;
  action: 'adopted' | 'modified' | 'rejected';
  preferenceKey?: string;
  turnId?: string;
  /** P11.4b 反馈明细：输出/块/当时冻结的 profile 快照 */
  outputId?: string;
  blockId?: string;
  resolvedSnapshotId?: string;
};

/**
 * 反馈明细不带迁移：style_feedback 只有 preference_key 一个自由文本列（P11.4b 不得新增迁移），
 * 所以把 output/block/快照引用以确定性前缀写进 preference_key，可解析、可审计；
 * turn_id 走原生列。反馈依然只是行为记录，绝不自动生成或修改偏好。
 */
export function encodeFeedbackRefs(input: {
  preferenceKey?: string;
  outputId?: string;
  blockId?: string;
  resolvedSnapshotId?: string;
}): string {
  const refs: string[] = [];
  if (input.outputId) refs.push(`output=${input.outputId}`);
  if (input.blockId) refs.push(`block=${input.blockId}`);
  if (input.resolvedSnapshotId) refs.push(`snapshot=${input.resolvedSnapshotId}`);
  const key = (input.preferenceKey ?? '').trim();
  return refs.length > 0 ? `refs:${refs.join(',')};key=${key}` : key;
}

/** 反解反馈里的引用，供审计与「这条反馈来自哪一块」展示。 */
export function decodeFeedbackRefs(preferenceKey: string): {
  outputId: string | null; blockId: string | null; resolvedSnapshotId: string | null; key: string;
} {
  if (!preferenceKey.startsWith('refs:')) {
    return { outputId: null, blockId: null, resolvedSnapshotId: null, key: preferenceKey };
  }
  const [refPart, ...rest] = preferenceKey.slice(5).split(';');
  const map = new Map<string, string>();
  for (const pair of (refPart ?? '').split(',')) {
    const [k, v] = pair.split('=');
    if (k && v) map.set(k, v);
  }
  const keyPart = rest.join(';');
  return {
    outputId: map.get('output') ?? null,
    blockId: map.get('block') ?? null,
    resolvedSnapshotId: map.get('snapshot') ?? null,
    key: keyPart.startsWith('key=') ? keyPart.slice(4) : keyPart,
  };
}

/** 记录作者对草稿的反馈，只用于统计，不创建/修改偏好。 */
export async function recordStyleFeedback(input: RecordFeedbackInput): Promise<StyleFeedbackRow> {
  const [row] = await db.insert(styleFeedback).values({
    ownerId: input.ownerId,
    projectId: input.projectId,
    chapterId: input.chapterId ?? null,
    action: input.action,
    preferenceKey: encodeFeedbackRefs({
      ...(input.preferenceKey !== undefined ? { preferenceKey: input.preferenceKey } : {}),
      ...(input.outputId !== undefined ? { outputId: input.outputId } : {}),
      ...(input.blockId !== undefined ? { blockId: input.blockId } : {}),
      ...(input.resolvedSnapshotId !== undefined ? { resolvedSnapshotId: input.resolvedSnapshotId } : {}),
    }),
    turnId: input.turnId ?? null,
  }).returning();
  if (!row) throw new Error('反馈记录失败');
  return row;
}
