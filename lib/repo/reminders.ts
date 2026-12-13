import 'server-only';
import { and, eq, sql } from 'drizzle-orm';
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

/**
 * P13.8.9 提醒展示状态：
 * - eligible：符合展示条件，但前端尚未确认渲染（不算「已打扰」）
 * - shown：前端已确认渲染
 * - dismissed：用户主动关闭
 * - expired：超过展示有效期（当天未确认渲染，跨日后自动视为过期）
 */
export type ReminderShowState = 'eligible' | 'shown' | 'dismissed' | 'expired';

/** 前端确认渲染后调用：把当天状态推进为 shown，幂等。 */
export async function confirmReminderShown(ownerId: string, localDate: string): Promise<void> {
  await db.insert(dailyReminderShows)
    .values({ ownerId, localDate, state: 'shown', shownAt: new Date() })
    .onConflictDoUpdate({
      target: [dailyReminderShows.ownerId, dailyReminderShows.localDate],
      // 已被 dismiss 的不再改回 shown，避免用户关掉后又被标记成又展示了一次。
      set: { state: sql`case when ${dailyReminderShows.state} = 'dismissed' then 'dismissed' else 'shown' end` },
    });
}

/** 用户点「知道了」：当天不再出现，幂等。 */
export async function dismissReminder(ownerId: string, localDate: string): Promise<void> {
  await db.insert(dailyReminderShows)
    .values({ ownerId, localDate, state: 'dismissed', dismissedAt: new Date() })
    .onConflictDoUpdate({
      target: [dailyReminderShows.ownerId, dailyReminderShows.localDate],
      set: { state: 'dismissed', dismissedAt: new Date() },
    });
}

/** 读取某天已记录的状态；没有记录返回 null。 */
export async function getReminderShowState(ownerId: string, localDate: string): Promise<ReminderShowState | null> {
  const [row] = await db.select({ state: dailyReminderShows.state }).from(dailyReminderShows)
    .where(and(eq(dailyReminderShows.ownerId, ownerId), eq(dailyReminderShows.localDate, localDate)))
    .limit(1);
  return (row?.state as ReminderShowState | undefined) ?? null;
}

/**
 * 判断今天是否还应该展示提醒。
 *
 * P13.8.9 关键修正：本函数只做判断并返回「是否符合展示条件」（eligible），
 * 绝不在返回前写 shown——只有前端确认渲染后才由 confirmReminderShown 落库。
 * 这样「接口返回成功但前端没渲染」不会被误记为已打扰。
 */
export async function getInAppReminder(ownerId: string, now: Date = new Date()) {
  const settings = await getReminderSettings(ownerId);
  if (!settings.enabled || settings.channel !== 'in_app') {
    return { show: false, text: '', reason: '未开启或未授权', state: 'disabled' as const };
  }
  const today = localDateOf(now, settings.timezone);
  const [todayInfo, carry, todayState] = await Promise.all([
    todayEntryStatus(ownerId),
    getCarrySnapshot(ownerId),
    getReminderShowState(ownerId, today),
  ]);

  // 已关闭：今天不再打扰。
  if (todayState === 'dismissed') {
    return { show: false, text: '', reason: '今天已关闭提醒', state: 'dismissed' as const };
  }
  // 已确认渲染过：今天不重复打扰（沿用 P13.6 的「一天最多一次」）。
  if (todayState === 'shown') {
    return { show: false, text: '', reason: '今天已经提示过', state: 'shown' as const };
  }

  const decision = shouldShowInAppReminder({
    settings, now,
    lastShownLocalDate: null,
    todayRecorded: todayInfo.recorded,
    hasCarry: carry.decision !== null,
  });
  if (!decision.show) {
    return { show: false, text: '', reason: decision.reason, state: 'eligible' as const };
  }
  // 仅返回「符合条件」，不落库；前端渲染后再确认。
  return { show: true, text: decision.text, reason: decision.reason, state: 'eligible' as const, localDate: today };
}
