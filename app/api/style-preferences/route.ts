import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { assertOwnsProject } from '@/lib/repo/writing';
import {
  archiveStylePreference,
  disableStylePreference,
  enableStylePreference,
  listStylePreferences,
  recordStyleFeedback,
  setStylePreference,
} from '@/lib/repo/style-preferences';
import {
  DIMENSION_LABELS,
  PREFERENCE_DIMENSIONS,
  PREFERENCE_STATUSES,
  type PreferenceDimension,
  type PreferenceStatus,
} from '@/lib/style/preferences';
import { SCOPE_LEVEL_LABELS, scopeLabel, scopeLevel } from '@/lib/p11/preference-scope';
import { CHANNEL_FAMILY_IDS, CONTENT_FORM_IDS, PURPOSE_IDS } from '@/lib/p11/taxonomy';

/**
 * P11.4b 作者偏好管理 API：查看 / 确认 / 修改 / 启用 / 停用 / 归档，外加草稿反馈记录。
 *
 * 纪律：反馈只记行为，绝不自动生成或修改偏好；观察/建议不会因为被记录就进起草 Prompt；
 * 所有写入口校验 owner 与项目归属，作用域维度只接受 taxonomy 里的稳定 id。
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = z.string().uuid();
const DIMENSION_IDS = PREFERENCE_DIMENSIONS as readonly string[];

const bodySchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('set'),
    projectId: UUID.optional(),
    dimension: z.string().refine((v) => DIMENSION_IDS.includes(v), '不支持的偏好维度'),
    mode: z.enum(['observed', 'preferred', 'suggested']),
    enabled: z.boolean().default(true),
    text: z.string().min(1).max(300),
    scopeForm: z.enum(CONTENT_FORM_IDS).optional(),
    scopePurpose: z.enum(PURPOSE_IDS).optional(),
    scopeChannelFamily: z.enum(CHANNEL_FAMILY_IDS).optional(),
    scopeOutputId: UUID.optional(),
    status: z.enum(PREFERENCE_STATUSES).optional(),
    eventId: UUID.optional(),
  }),
  z.object({
    action: z.literal('enable'),
    preferenceId: UUID,
  }),
  z.object({
    action: z.literal('disable'),
    preferenceId: UUID,
  }),
  z.object({
    action: z.literal('archive'),
    preferenceId: UUID,
  }),
  z.object({
    action: z.literal('feedback'),
    projectId: UUID,
    chapterId: UUID.optional(),
    feedback: z.enum(['adopted', 'modified', 'rejected']),
    preferenceKey: z.string().max(200).optional(),
    turnId: UUID.optional(),
    outputId: UUID.optional(),
    blockId: UUID.optional(),
    resolvedSnapshotId: UUID.optional(),
  }),
]);

function bad(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

function fail(error: unknown) {
  const message = error instanceof Error ? error.message : '操作失败，请重试';
  return bad(message, /找不到/.test(message) ? 404 : 400);
}

export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const params = new URL(request.url).searchParams;
  const projectId = params.get('projectId') ?? '';
  const status = params.get('status') ?? '';
  if (!UUID.safeParse(projectId).success) return bad('项目 id 不合法');
  if (!(await assertOwnsProject(ownerId, projectId))) return bad('找不到这本稿子', 404);
  if (status && !(PREFERENCE_STATUSES as readonly string[]).includes(status)) return bad('状态不合法');
  const rows = await listStylePreferences(ownerId, projectId, {
    ...(status ? { status: status as PreferenceStatus } : { includeArchived: params.get('includeArchived') === 'true' }),
  });
  return NextResponse.json({
    preferences: rows.map((row) => {
      const scope = {
        projectId: row.scopeProjectId,
        scopeForm: row.scopeForm,
        scopePurpose: row.scopePurpose,
        scopeChannelFamily: row.scopeChannelFamily,
        scopeOutputId: row.scopeOutputId,
      };
      return {
        id: row.id,
        dimension: row.dimension,
        dimensionLabel: DIMENSION_LABELS[row.dimension as PreferenceDimension] ?? row.dimension,
        mode: row.mode,
        enabled: row.enabled,
        status: row.status,
        text: typeof row.value.text === 'string' ? row.value.text : '',
        scopeLabel: scopeLabel(scope),
        scopeLevel: SCOPE_LEVEL_LABELS[scopeLevel(scope)],
        verifiedAt: row.verifiedAt,
        updatedAt: row.updatedAt,
      };
    }),
  });
}

export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return bad('请求体不是合法 JSON');
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? '参数不合法');
  const input = parsed.data;

  try {
    if (input.action === 'feedback') {
      if (!(await assertOwnsProject(ownerId, input.projectId))) return bad('找不到这本稿子', 404);
      // 反馈只写行为记录；不创建偏好，也不改任何偏好状态。
      const row = await recordStyleFeedback({
        ownerId,
        projectId: input.projectId,
        action: input.feedback,
        ...(input.chapterId !== undefined ? { chapterId: input.chapterId } : {}),
        ...(input.preferenceKey !== undefined ? { preferenceKey: input.preferenceKey } : {}),
        ...(input.turnId !== undefined ? { turnId: input.turnId } : {}),
        ...(input.outputId !== undefined ? { outputId: input.outputId } : {}),
        ...(input.blockId !== undefined ? { blockId: input.blockId } : {}),
        ...(input.resolvedSnapshotId !== undefined ? { resolvedSnapshotId: input.resolvedSnapshotId } : {}),
      });
      return NextResponse.json({ ok: true, feedbackId: row.id, message: '已记录这次反馈，不会自动改你的偏好' });
    }

    if (input.action === 'enable' || input.action === 'disable' || input.action === 'archive') {
      const ok = input.action === 'enable'
        ? await enableStylePreference(ownerId, input.preferenceId)
        : input.action === 'disable'
          ? await disableStylePreference(ownerId, input.preferenceId)
          : await archiveStylePreference(ownerId, input.preferenceId);
      if (!ok) return bad('这条偏好不存在或不属于你', 404);
      const message = input.action === 'enable' ? '已启用' : input.action === 'disable' ? '已停用' : '已归档';
      return NextResponse.json({ ok: true, message });
    }

    if (input.projectId && !(await assertOwnsProject(ownerId, input.projectId))) {
      return bad('找不到这本稿子', 404);
    }
    const row = await setStylePreference({
      ownerId,
      dimension: input.dimension,
      mode: input.mode,
      enabled: input.enabled,
      value: { text: input.text },
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.scopeForm !== undefined ? { scopeForm: input.scopeForm } : {}),
      ...(input.scopePurpose !== undefined ? { scopePurpose: input.scopePurpose } : {}),
      ...(input.scopeChannelFamily !== undefined ? { scopeChannelFamily: input.scopeChannelFamily } : {}),
      ...(input.scopeOutputId !== undefined ? { scopeOutputId: input.scopeOutputId } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.eventId !== undefined ? { sourceEventId: input.eventId } : {}),
    });
    return NextResponse.json({ ok: true, preferenceId: row.id, message: '偏好已保存（只在你确认的范围内生效）' });
  } catch (error) {
    return fail(error);
  }
}
