'use server';

import { revalidatePath } from 'next/cache';
import { requireOwnerId } from '@/lib/auth/session';
import { setDriveLevel } from '@/lib/repo/conversation';
import { DRIVE_LEVELS, type DriveLevel } from '@/lib/agent/types';

export type ActionResult = { ok: boolean; message: string };

/** 切换驾驶等级（Q7：存 project_revisions，默认 L3）。归属校验在仓储层。 */
export async function setDriveLevelAction(projectId: string, level: DriveLevel): Promise<ActionResult> {
  const ownerId = await requireOwnerId();
  if (!DRIVE_LEVELS.includes(level)) return { ok: false, message: '未知驾驶等级' };
  try {
    await setDriveLevel(ownerId, projectId, level);
    revalidatePath(`/studio/${projectId}/workbench`);
    return { ok: true, message: `已切换到 ${level}` };
  } catch {
    return { ok: false, message: '切换失败：找不到这本稿子或无权修改' };
  }
}
