import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { localDateOf } from '@/lib/p13/shared';
import { getInAppReminder, getReminderSettings, markReminderShown } from '@/lib/repo/reminders';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 读取一次应用内轻提示（只读展示判断，不主动推送）。 */
export async function GET() {
  const ownerId = await requireOwnerId();
  return NextResponse.json(await getInAppReminder(ownerId));
}

/** 作者点「知道了」：今天不再出现，同样按 owner 本地自然日。 */
export async function POST() {
  const ownerId = await requireOwnerId();
  const settings = await getReminderSettings(ownerId);
  await markReminderShown(ownerId, localDateOf(new Date(), settings.timezone));
  return NextResponse.json({ ok: true });
}
