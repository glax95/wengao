import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerId } from '@/lib/auth/session';
import { localDateOf } from '@/lib/p13/shared';
import {
  getInAppReminder, getReminderSettings, confirmReminderShown, dismissReminder,
} from '@/lib/repo/reminders';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const actionSchema = z.object({
  action: z.enum(['shown', 'dismiss', 'expire']),
  /** 可选：显式指定本地日期；不传则按 owner 时区取今天。 */
  localDate: z.string().optional(),
});

/**
 * 读取一次应用内轻提示：只判断是否符合展示条件，**不写任何状态**（P13.8.9）。
 * 前端渲染成功后另行 POST { action: 'shown' } 确认曝光。
 */
export async function GET() {
  const ownerId = await requireOwnerId();
  return NextResponse.json(await getInAppReminder(ownerId));
}

/**
 * 状态流转：shown = 前端确认渲染；dismiss = 用户关闭；expire = 标记过期。
 * 重复调用幂等——同一本地自然日只有一行（owner + local_date 主键）。
 */
export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const parsed = actionSchema.safeParse(raw ?? { action: 'dismiss' });
  if (!parsed.success) {
    return NextResponse.json({ error: '动作参数不合法' }, { status: 400 });
  }
  const settings = await getReminderSettings(ownerId);
  const localDate = parsed.data.localDate ?? localDateOf(new Date(), settings.timezone);

  if (parsed.data.action === 'shown') {
    await confirmReminderShown(ownerId, localDate);
  } else {
    // dismiss 与 expire 都表示「今天不再打扰」，用 dismissed 收口，避免同一键多态冲突。
    await dismissReminder(ownerId, localDate);
  }
  return NextResponse.json({ ok: true, state: parsed.data.action === 'shown' ? 'shown' : 'dismissed' });
}
