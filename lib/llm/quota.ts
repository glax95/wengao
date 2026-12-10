import 'server-only';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { llmQuotas } from '@/lib/db/schema';
import type { Provider } from '@/lib/llm/client';

/**
 * LLM 配额（决策 Q11）：按 owner 每日配额 + 单次上限，设置页可见用量；
 * 自备 Key（custom）不限额，不记配额。免密钥通道未配置时不会产生调用，也不计数。
 */

export const DEFAULT_DAILY_LIMIT = 50;

function todayKey(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

export type QuotaStatus = {
  provider: Provider;
  day: string;
  used: number;
  dailyLimit: number;
  allowed: boolean;
  reason?: string | undefined;
};

/** 读取当日配额状态；无记录视为 0 用量。 */
export async function quotaStatus(ownerId: string, provider: Provider): Promise<QuotaStatus> {
  const day = todayKey();
  if (provider === 'custom') {
    return { provider, day, used: 0, dailyLimit: 0, allowed: true };
  }
  const rows = await db
    .select()
    .from(llmQuotas)
    .where(and(eq(llmQuotas.ownerId, ownerId), eq(llmQuotas.day, day)))
    .limit(1);
  const row = rows[0];
  const used = row?.used ?? 0;
  const dailyLimit = row?.dailyLimit ?? DEFAULT_DAILY_LIMIT;
  return {
    provider,
    day,
    used,
    dailyLimit,
    allowed: used < dailyLimit,
    reason: used < dailyLimit ? undefined : '今日免密钥额度已用完，可稍后再试或在设置里填自备 Key。',
  };
}

/** 原子地占一个额度：返回是否占用成功。并发下用条件更新避免超发。 */
export async function consumeQuota(ownerId: string, provider: Provider): Promise<QuotaStatus> {
  const status = await quotaStatus(ownerId, provider);
  if (provider === 'custom') return status;
  if (!status.allowed) return status;
  // upsert 后带条件自增：只有 used < daily_limit 的行才 +1
  await db
    .insert(llmQuotas)
    .values({ ownerId, day: status.day, used: 0, dailyLimit: DEFAULT_DAILY_LIMIT })
    .onConflictDoNothing();
  await db
    .update(llmQuotas)
    .set({ used: sql`${llmQuotas.used} + 1`, updatedAt: new Date() })
    .where(
      and(
        eq(llmQuotas.ownerId, ownerId),
        eq(llmQuotas.day, status.day),
        sql`${llmQuotas.used} < ${llmQuotas.dailyLimit}`,
      ),
    );
  return quotaStatus(ownerId, provider);
}

/**
 * 退还一个额度（DEBT-006）：取消或模型调用失败时把刚才占用的次数还回去。
 * 条件更新保证 used 不会降到负数，也不影响别的作者/日期；custom 不计数直接返回。
 */
export async function refundQuota(ownerId: string, provider: Provider, consumedDay?: string): Promise<void> {
  if (provider === 'custom') return;
  // 必须退还到「当初扣的那一天」；跨 UTC 零点重算 todayKey 会退错日（深审 Should Fix）。
  const day = consumedDay ?? todayKey();
  await db
    .update(llmQuotas)
    .set({ used: sql`GREATEST(${llmQuotas.used} - 1, 0)`, updatedAt: new Date() })
    .where(and(eq(llmQuotas.ownerId, ownerId), eq(llmQuotas.day, day)));
}

/** 设置页可见的用量；自备 Key 标注不限额。 */
export async function visibleUsage(ownerId: string, provider: Provider): Promise<string> {
  const s = await quotaStatus(ownerId, provider);
  return provider === 'custom'
    ? '自备 Key · 不限额'
    : `${s.used} / ${s.dailyLimit} 次（今日）`;
}
