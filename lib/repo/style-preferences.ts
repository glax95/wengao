import 'server-only';
import { and, eq, isNull, or } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  styleFeedback,
  stylePreferences,
  type StyleFeedbackRow,
  type StylePreferenceRow,
} from '@/lib/db/schema';
import { PREFERENCE_DIMENSIONS, type PreferenceMode } from '@/lib/style/preferences';

/**
 * P10.3 偏好仓储：偏好是作者级资产，项目级 scope 删除项目时只清空不删行；
 * 反馈只写行为记录，绝不自动转成偏好。
 */

export async function listStylePreferences(
  ownerId: string,
  projectId: string,
): Promise<StylePreferenceRow[]> {
  return db.select().from(stylePreferences).where(and(
    eq(stylePreferences.ownerId, ownerId),
    or(isNull(stylePreferences.scopeProjectId), eq(stylePreferences.scopeProjectId, projectId)),
  ));
}

export type SetPreferenceInput = {
  ownerId: string;
  dimension: string;
  mode: PreferenceMode;
  enabled: boolean;
  value: Record<string, unknown>;
  projectId?: string;
};

/** 作者确认/修改/关闭偏好；同 owner+维度+scope 唯一。 */
export async function setStylePreference(input: SetPreferenceInput): Promise<StylePreferenceRow> {
  if (!(PREFERENCE_DIMENSIONS as readonly string[]).includes(input.dimension)) {
    throw new Error('不支持的偏好维度');
  }
  if (!['observed', 'preferred', 'suggested'].includes(input.mode)) throw new Error('不支持的偏好来源');
  const scope = input.projectId ?? null;
  const [existing] = await db.select().from(stylePreferences).where(and(
    eq(stylePreferences.ownerId, input.ownerId),
    eq(stylePreferences.dimension, input.dimension),
    scope ? eq(stylePreferences.scopeProjectId, scope) : isNull(stylePreferences.scopeProjectId),
  )).limit(1);

  if (existing) {
    const [row] = await db.update(stylePreferences)
      .set({ mode: input.mode, enabled: input.enabled, value: input.value, updatedAt: new Date() })
      .where(eq(stylePreferences.id, existing.id))
      .returning();
    if (!row) throw new Error('偏好更新失败');
    return row;
  }
  const [row] = await db.insert(stylePreferences).values({
    ownerId: input.ownerId,
    dimension: input.dimension,
    mode: input.mode,
    enabled: input.enabled,
    value: input.value,
    scopeProjectId: scope,
  }).returning();
  if (!row) throw new Error('偏好写入失败');
  return row;
}

/** 关闭偏好（保留历史，不删除）；跨 owner 返回 false。 */
export async function disableStylePreference(ownerId: string, preferenceId: string): Promise<boolean> {
  const rows = await db.update(stylePreferences)
    .set({ enabled: false, updatedAt: new Date() })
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
};

/** 记录作者对草稿的反馈，只用于统计，不创建/修改偏好。 */
export async function recordStyleFeedback(input: RecordFeedbackInput): Promise<StyleFeedbackRow> {
  const [row] = await db.insert(styleFeedback).values({
    ownerId: input.ownerId,
    projectId: input.projectId,
    chapterId: input.chapterId ?? null,
    action: input.action,
    preferenceKey: input.preferenceKey ?? '',
    turnId: input.turnId ?? null,
  }).returning();
  if (!row) throw new Error('反馈记录失败');
  return row;
}
