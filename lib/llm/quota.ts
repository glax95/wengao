import 'server-only';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { llmQuotas, llmQuotaReservations } from '@/lib/db/schema';
import type { Provider } from '@/lib/llm/client';

/**
 * LLM 配额（决策 Q11）：按 owner 每日配额 + 单次上限，设置页可见用量；
 * 自备 Key（custom）不限额，不记配额。免密钥通道未配置时不会产生调用，也不计数。
 *
 * P8.1：
 * - 「本次是否占额成功」(accepted) 与「当前配额是否用完」(allowed) 分开表达；
 *   allowed 是占额后的总量判断，绝不再被当作本次成功与否（旧 bug：最后一格被扣却拒调模型）。
 * - 占额用单条 UPDATE ... WHERE used < daily_limit RETURNING，数据库原子判定，并发不超发。
 * - 每次占额生成一条 llm_quota_reservations，退款走条件状态迁移，数据库级幂等，
 *   跨 UTC 零点按 reservation.day 退原日。
 * - 状态：reserved → committed（调用成功）/ refunded（失败或业务未采纳）/ expired（GC 超时未结算）。
 */

export const DEFAULT_DAILY_LIMIT = 50;

/** 预留超时：30 分钟未结算由 GC 条件退款并标 expired。 */
export const RESERVATION_TTL_MS = 30 * 60 * 1000;

export function todayKey(now: Date = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`;
}

export type QuotaStatus = {
  provider: Provider;
  day: string;
  used: number;
  dailyLimit: number;
  allowed: boolean;
  reason?: string | undefined;
};

/** 占额结果：accepted 是本次是否真的占用，allowed 是占额后是否还有余量（兼容旧读法）。 */
export type QuotaConsumeResult = QuotaStatus & {
  accepted: boolean;
  reservationId: string | null;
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

/**
 * 原子占一个额度。accepted 依据本次条件 UPDATE 的返回行，不通过写入后总量反推。
 * 配额行 upsert、条件自增、预留落库在同一事务内完成，避免「额度扣了但没有预留记录」。
 */
export async function consumeQuota(ownerId: string, provider: Provider): Promise<QuotaConsumeResult> {
  if (provider === 'custom') {
    const status = await quotaStatus(ownerId, provider);
    return { ...status, accepted: true, reservationId: null };
  }

  return db.transaction(async (tx) => {
    const day = todayKey();
    await tx
      .insert(llmQuotas)
      .values({ ownerId, day, used: 0, dailyLimit: DEFAULT_DAILY_LIMIT })
      .onConflictDoNothing();

    // 单条原子语句：只有 used < daily_limit 的行才 +1；返回行即本次占额成功。
    const updated = await tx
      .update(llmQuotas)
      .set({ used: sql`${llmQuotas.used} + 1`, updatedAt: new Date() })
      .where(
        and(
          eq(llmQuotas.ownerId, ownerId),
          eq(llmQuotas.day, day),
          sql`${llmQuotas.used} < ${llmQuotas.dailyLimit}`,
        ),
      )
      .returning({ used: llmQuotas.used, dailyLimit: llmQuotas.dailyLimit });
    const row = updated[0];
    if (!row) {
      // 没占到额度：读回真实用量，accepted=false，不写预留、不留已扣额度。
      const current = await tx
        .select({ used: llmQuotas.used, dailyLimit: llmQuotas.dailyLimit })
        .from(llmQuotas)
        .where(and(eq(llmQuotas.ownerId, ownerId), eq(llmQuotas.day, day)))
        .limit(1);
      const used = current[0]?.used ?? DEFAULT_DAILY_LIMIT;
      const dailyLimit = current[0]?.dailyLimit ?? DEFAULT_DAILY_LIMIT;
      return {
        provider, day, used, dailyLimit,
        allowed: used < dailyLimit,
        reason: '今日免密钥额度已用完，可稍后再试或在设置里填自备 Key。',
        accepted: false,
        reservationId: null,
      };
    }

    const reserved = await tx
      .insert(llmQuotaReservations)
      .values({ ownerId, day, kind: 'keyless', status: 'reserved' })
      .returning({ id: llmQuotaReservations.id });
    const reservationId = reserved[0]?.id ?? null;
    return {
      provider, day,
      used: row.used,
      dailyLimit: row.dailyLimit,
      allowed: row.used < row.dailyLimit,
      reason: row.used < row.dailyLimit ? undefined : '今日免密钥额度已用完，可稍后再试或在设置里填自备 Key。',
      accepted: true,
      reservationId,
    };
  });
}

/** 预留状态迁移结果。 */
export type SettleResult = { ok: boolean; day?: string };

/**
 * 调用成功后把 reserved 结算为 committed。幂等：已是 committed 再调用不再改状态。
 */
export async function commitReservation(ownerId: string, reservationId: string): Promise<SettleResult> {
  const rows = await db
    .update(llmQuotaReservations)
    .set({ status: 'committed', committedAt: new Date() })
    .where(
      and(
        eq(llmQuotaReservations.id, reservationId),
        eq(llmQuotaReservations.ownerId, ownerId),
        eq(llmQuotaReservations.status, 'reserved'),
      ),
    )
    .returning({ day: llmQuotaReservations.day });
  return rows[0] ? { ok: true, day: rows[0].day } : { ok: false };
}

/**
 * 退还一个额度（DB 级幂等）。reserved→refunded（调用失败）或 committed→refunded（业务未采纳）都允许；
 * 已是 refunded/expired 时条件 UPDATE 不命中，绝不重复退。退到预留记录当初的 day，跨 UTC 零点不退错日。
 */
export async function refundReservation(ownerId: string, reservationId: string): Promise<SettleResult> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(llmQuotaReservations)
      .set({ status: 'refunded', refundedAt: new Date() })
      .where(
        and(
          eq(llmQuotaReservations.id, reservationId),
          eq(llmQuotaReservations.ownerId, ownerId),
          inArray(llmQuotaReservations.status, ['reserved', 'committed']),
        ),
      )
      .returning({ day: llmQuotaReservations.day });
    const row = rows[0];
    if (!row) return { ok: false };
    await tx
      .update(llmQuotas)
      .set({ used: sql`GREATEST(${llmQuotas.used} - 1, 0)`, updatedAt: new Date() })
      .where(and(eq(llmQuotas.ownerId, ownerId), eq(llmQuotas.day, row.day)));
    return { ok: true, day: row.day };
  });
}

/**
 * 兼容旧调用方（无预留 id 的按日退还）：条件更新保证 used 不为负，只退指定日期。
 * 新链路一律用 refundReservation；本函数仅服务历史脚本与无预留场景。
 */
export async function refundQuota(ownerId: string, provider: Provider, consumedDay?: string): Promise<void> {
  if (provider === 'custom') return;
  const day = consumedDay ?? todayKey();
  await db
    .update(llmQuotas)
    .set({ used: sql`GREATEST(${llmQuotas.used} - 1, 0)`, updatedAt: new Date() })
    .where(and(eq(llmQuotas.ownerId, ownerId), eq(llmQuotas.day, day)));
}

/**
 * GC：把超过 TTL 仍未结算的 reserved 预留条件置 expired 并退还原日额度。
 * 只处理 reserved，不碰 committed/refunded/expired，重复运行不会重复退。
 * now 可注入，测试用秒级推进；生产用真实时间。
 */
export async function expireStaleReservations(now: Date = new Date()): Promise<{ expired: number }> {
  return db.transaction(async (tx) => {
    const cutoff = new Date(now.getTime() - RESERVATION_TTL_MS);
    const stale = await tx
      .select({ id: llmQuotaReservations.id, ownerId: llmQuotaReservations.ownerId, day: llmQuotaReservations.day })
      .from(llmQuotaReservations)
      .where(
        and(
          eq(llmQuotaReservations.status, 'reserved'),
          sql`${llmQuotaReservations.createdAt} < ${cutoff}`,
        ),
      );
    let expired = 0;
    for (const item of stale) {
      const moved = await tx
        .update(llmQuotaReservations)
        .set({ status: 'expired' })
        .where(
          and(
            eq(llmQuotaReservations.id, item.id),
            eq(llmQuotaReservations.status, 'reserved'),
          ),
        )
        .returning({ id: llmQuotaReservations.id });
      if (!moved[0]) continue; // 并发下已被别的 GC 结算
      await tx
        .update(llmQuotas)
        .set({ used: sql`GREATEST(${llmQuotas.used} - 1, 0)`, updatedAt: new Date() })
        .where(and(eq(llmQuotas.ownerId, item.ownerId), eq(llmQuotas.day, item.day)));
      expired += 1;
    }
    return { expired };
  });
}

/** 设置页可见的用量；自备 Key 标注不限额。 */
export async function visibleUsage(ownerId: string, provider: Provider): Promise<string> {
  const s = await quotaStatus(ownerId, provider);
  return provider === 'custom'
    ? '自备 Key · 不限额'
    : `${s.used} / ${s.dailyLimit} 次（今日）`;
}
