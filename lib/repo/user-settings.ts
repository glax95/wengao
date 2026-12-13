import 'server-only';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { userSettings } from '@/lib/db/schema';
import { assertIanaTimezone } from '@/lib/p13/shared';

/**
 * P13.8.1 时区设置（owner 级）。
 *
 * 纪律：
 * - 时区只影响「此后写入的业务日期」；已写入的 daily_entries.local_date 是写入时快照，
 *   切换时区不回填、不重算，历史归属不漂移。
 * - 读取失败或从未设置时回退 Asia/Shanghai，但通过 source 明确告知，不静默当作真实时区。
 */

export const FALLBACK_TIMEZONE = 'Asia/Shanghai';

export type TimezoneSetting = {
  timezone: string;
  /** 'owner' = 作者显式设置过；'default' = 从未设置，走回退值 */
  source: 'owner' | 'default';
};

/** 读取作者时区与其来源。 */
export async function getTimezoneSetting(ownerId: string): Promise<TimezoneSetting> {
  const [row] = await db.select({ timezone: userSettings.timezone }).from(userSettings)
    .where(eq(userSettings.ownerId, ownerId)).limit(1);
  if (!row?.timezone) return { timezone: FALLBACK_TIMEZONE, source: 'default' };
  return { timezone: row.timezone, source: 'owner' };
}

/**
 * 保存作者时区。只写设置，不改任何历史记录。
 * 非法时区抛错，由调用方转 400，不落库。
 */
export async function setOwnerTimezone(ownerId: string, timezone: string): Promise<TimezoneSetting> {
  const tz = assertIanaTimezone(timezone);
  await db.insert(userSettings).values({ ownerId, timezone: tz })
    .onConflictDoUpdate({
      target: userSettings.ownerId,
      set: { timezone: tz, updatedAt: new Date() },
    });
  return { timezone: tz, source: 'owner' };
}

/**
 * 首次使用时按浏览器时区初始化：仅当作者从未设置过时写入，已有设置绝不覆盖。
 * 返回最终生效的时区与是否本次新写入。
 */
export async function initTimezoneIfUnset(
  ownerId: string,
  timezone: string,
): Promise<{ setting: TimezoneSetting; initialized: boolean }> {
  const current = await getTimezoneSetting(ownerId);
  if (current.source === 'owner') return { setting: current, initialized: false };
  const setting = await setOwnerTimezone(ownerId, timezone);
  return { setting, initialized: true };
}
