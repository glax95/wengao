import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { getReminderSettings, pauseReminder, updateReminderSettings } from '@/lib/repo/reminders';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const patchSchema = z.object({
  action: z.literal('update').optional(),
  enabled: z.boolean(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '提醒时间应为 HH:mm').optional(),
  timezone: z.string().min(1).max(100).optional(),
  pausedUntil: z.string().datetime({ offset: true }).nullable().optional(),
  channel: z.enum(['in_app', '']).optional(),
});
const pauseSchema = z.object({ action: z.literal('pause'), days: z.union([z.literal(1), z.literal(3), z.literal(7)]) });
const requestSchema = z.union([patchSchema, pauseSchema]);

/** P13.6 提醒设置：默认关闭；开启必须显式授权 in_app，不接邮件/短信/Push。 */
export async function GET() {
  const ownerId = await requireOwnerId();
  return NextResponse.json({ settings: await getReminderSettings(ownerId) });
}

export async function PATCH(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const parsed = requestSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? '请求格式不对' }, { status: 400 });
  }
  try {
    const settings = parsed.data.action === 'pause'
      ? await pauseReminder(ownerId, parsed.data.days)
      : await updateReminderSettings(ownerId, parsed.data);
    return NextResponse.json({ settings });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : '保存失败' }, { status: 400 });
  }
}
