import 'server-only';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { dailyReminderShows, userSettings } from '@/lib/db/schema';
import { assertIanaTimezone, localDateOf } from '@/lib/p13/shared';
import { isValidReminderTime, shouldShowInAppReminder, type ReminderSettings } from '@/lib/p13/reminder';
import { getOwnerTimezone } from './daily-entries';
import { todayEntryStatus } from './habits';
import { getCarrySnapshot } from './writing-carry';

const DEFAULT_TIME = '20:00';
const DEFAULT_TIMEZONE = 'Asia/Shanghai';

/** 读取提醒设置；没有设置行时返回关闭态，绝不隐式授权。 */
export async function getReminderSettings(ownerId: string): Promise<ReminderSettings> {
  const [row] = await db.select().from(userSettings)
    .where(eq(userSettings.ownerId, ownerId)).limit(1);
  return {
    enabled: row?.reminderEnabled ?? false,
    time: row?.reminderTime ?? DEFAULT_TIME,
    timezone: row?.timezone ?? DEFAULT_TIMEZONE,
    pausedUntil: row?.reminderPausedUntil?.toISOString() ?? null,
    channel: row?.reminderChannel ?? '',
  };
}

export type ReminderPatch = {
  enabled: boolean;
  time?: string | undefined;
  timezone?: string | undefined;
  pausedUntil?: string | null | undefined;
  channel?: string | undefined;
};

/**
 * 作者主动更新提醒设置。开启时必须显式授权 in_app 渠道，其他渠道一律拒绝。
 */
export async function updateReminderSettings(ownerId: string, patch: ReminderPatch): Promise<ReminderSettings> {
  if (patch.enabled && patch.channel !== 'in_app') {
    throw new Error('开启提醒必须显式授权应用内轻提示渠道');
  }
  if (patch.time !== undefined && !isValidReminderTime(patch.time)) {
    throw new Error('提醒时间格式不合法（应为 HH:mm）');
  }
  if (patch.timezone !== undefined) assertIanaTimezone(patch.timezone);
  if (patch.pausedUntil !== undefined && patch.pausedUntil !== null && Number.isNaN(Date.parse(patch.pausedUntil))) {
    throw new Error('暂停时间格式不合法');
  }
  const values = {
    ownerId,
    reminderEnabled: patch.enabled,
    reminderTime: patch.time ?? DEFAULT_TIME,
    timezone: patch.timezone ?? await getOwnerTimezone(ownerId),
    reminderChannel: patch.channel ?? '',
    reminderPausedUntil: patch.pausedUntil ? new Date(patch.pausedUntil) : null,
    updatedAt: new Date(),
  };
  await db.insert(userSettings).values(values).onConflictDoUpdate({
    target: userSettings.ownerId,
    set: {
      reminderEnabled: values.reminderEnabled,
      reminderTime: values.reminderTime,
      timezone: values.timezone,
      reminderChannel: values.reminderChannel,
      reminderPausedUntil: values.reminderPausedUntil,
      updatedAt: values.updatedAt,
    },
  });
  return getReminderSettings(ownerId);
}

/** 一键暂停 1/3/7 天；暂停只影响轻提示，不影响记录与写作数据。 */
export async function pauseReminder(ownerId: string, days: 1 | 3 | 7): Promise<ReminderSettings> {
  const until = new Date(Date.now() + days * 86400000);
  await db.insert(userSettings).values({
    ownerId,
    reminderPausedUntil: until,
    reminderTime: DEFAULT_TIME,
    timezone: await getOwnerTimezone(ownerId),
  }).onConflictDoUpdate({
    target: userSettings.ownerId,
    set: { reminderPausedUntil: until, updatedAt: new Date() },
  });
  return getReminderSettings(ownerId);
}

/** 记录某 owner 某本地自然日已经提示过，避免重复催促。 */
export async function markReminderShown(ownerId: string, localDate: string): Promise<void> {
  await db.insert(dailyReminderShows)
    .values({ ownerId, localDate })
    .onConflictDoNothing();
}

/**
 * 按需计算应用内轻提示：不发送站外通知、不写每日记录、不产生 AI 费用。
 */
export async function getInAppReminder(ownerId: string, now: Date = new Date()) {
  const settings = await getReminderSettings(ownerId);
  if (!settings.enabled || settings.channel !== 'in_app') {
    return { show: false, text: '', reason: '未开启或未授权' };
  }
  const today = localDateOf(now, settings.timezone);
  const [todayInfo, carry, shown] = await Promise.all([
    todayEntryStatus(ownerId),
    getCarrySnapshot(ownerId),
    db.select({ localDate: dailyReminderShows.localDate }).from(dailyReminderShows)
      .where(and(eq(dailyReminderShows.ownerId, ownerId), eq(dailyReminderShows.localDate, today)))
      .limit(1),
  ]);
  const decision = shouldShowInAppReminder({
    settings, now,
    lastShownLocalDate: shown[0]?.localDate ?? null,
    todayRecorded: todayInfo.recorded,
    hasCarry: carry.decision !== null,
  });
  if (decision.show) await markReminderShown(ownerId, today);
  return { show: decision.show, text: decision.text, reason: decision.reason };
}
