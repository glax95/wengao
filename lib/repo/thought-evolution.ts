import 'server-only';
import { and, asc, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { ideaCards, thoughtEvolutionEvents, thoughtInsights, type P15EvidenceRef } from '@/lib/db/schema';

/**
 * P15.2 观点演变时间线（§25.3/§25.4）：
 * - 同一思想对象的阶段表达按时间展示，旧观点不覆盖；
 * - 每条阶段必须带前后原文与时间 + 来源，作者确认的观点变化才有确认凭据；
 * - AI 观察默认作为 pending 阶段，作者可确认或排除，不自动升级为「作者改变了立场」。
 */

const PHASES = ['earliest', 'supplement', 'evidence', 'counterexample', 'correction', 'current'] as const;
export type EvolutionPhase = (typeof PHASES)[number];

/** 校验思想卡归属当前 owner。 */
export async function assertCardOwned(ownerId: string, cardId: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(cardId)) return false;
  const [row] = await db.select({ id: ideaCards.id }).from(ideaCards)
    .where(and(eq(ideaCards.id, cardId), eq(ideaCards.ownerId, ownerId)))
    .limit(1);
  return Boolean(row);
}

/** 追加一个演变阶段；owner 校验，前后原文不得同时为空。 */
export async function appendEvolution(input: {
  ownerId: string;
  ideaCardId: string;
  phase: EvolutionPhase;
  beforeText: string;
  afterText: string;
  sourceRefs: P15EvidenceRef[];
}): Promise<typeof thoughtEvolutionEvents.$inferSelect | null> {
  if (!(await assertCardOwned(input.ownerId, input.ideaCardId))) return null;
  if (!PHASES.includes(input.phase)) throw new Error('不支持的演变阶段');
  if (!input.beforeText.trim() && !input.afterText.trim()) throw new Error('演变前后原文不能同时为空');
  const [row] = await db.insert(thoughtEvolutionEvents).values({
    ownerId: input.ownerId,
    ideaCardId: input.ideaCardId,
    phase: input.phase,
    beforeText: input.beforeText.slice(0, 4000),
    afterText: input.afterText.slice(0, 4000),
    sourceRefs: input.sourceRefs.slice(0, 10),
  }).returning();
  return row ?? null;
}

/** 按时间顺序读取某思想对象的完整演变（owner 隔离）。 */
export async function listEvolution(ownerId: string, ideaCardId: string): Promise<{
  card: { id: string; content: string; status: string } | null;
  timeline: Array<typeof thoughtEvolutionEvents.$inferSelect>;
}> {
  if (!(await assertCardOwned(ownerId, ideaCardId))) return { card: null, timeline: [] };
  const [card] = await db.select({ id: ideaCards.id, content: ideaCards.content, status: ideaCards.status })
    .from(ideaCards).where(and(eq(ideaCards.id, ideaCardId), eq(ideaCards.ownerId, ownerId))).limit(1);
  const timeline = await db.select().from(thoughtEvolutionEvents)
    .where(and(eq(thoughtEvolutionEvents.ownerId, ownerId), eq(thoughtEvolutionEvents.ideaCardId, ideaCardId)))
    .orderBy(asc(thoughtEvolutionEvents.at), asc(thoughtEvolutionEvents.id));
  return { card: card ?? null, timeline };
}

/**
 * 从一条 conflict 洞察生成两条演变阶段（前后原文并列，默认 earliest/current）。
 * 不判断「立场改变」，展示前后原文与时间，交由作者确认；来源是洞察引用的真实记录。
 */
export async function seedEvolutionFromConflict(input: {
  ownerId: string;
  ideaCardId: string;
  insightId: string;
}): Promise<Array<typeof thoughtEvolutionEvents.$inferSelect> | null> {
  if (!(await assertCardOwned(input.ownerId, input.ideaCardId))) return null;
  const [insight] = await db.select().from(thoughtInsights)
    .where(and(eq(thoughtInsights.id, input.insightId), eq(thoughtInsights.ownerId, input.ownerId)))
    .limit(1);
  if (!insight || insight.insightType !== 'conflict') return null;
  const excerpts = insight.evidenceExcerpts ?? [];
  if (excerpts.length < 2) return null;
  // 幂等：同一洞察已生成过就不重复追加。
  const existing = await db.select().from(thoughtEvolutionEvents)
    .where(and(eq(thoughtEvolutionEvents.ownerId, input.ownerId), eq(thoughtEvolutionEvents.ideaCardId, input.ideaCardId)))
    .limit(1);
  if (existing.length > 0) return null;
  const refs = insight.evidenceRefs ?? [];
  const first = await appendEvolution({
    ownerId: input.ownerId,
    ideaCardId: input.ideaCardId,
    phase: 'earliest',
    beforeText: '',
    afterText: excerpts[excerpts.length - 1]!,
    sourceRefs: refs.length > 0 ? [refs[refs.length - 1]!] : [],
  });
  const second = await appendEvolution({
    ownerId: input.ownerId,
    ideaCardId: input.ideaCardId,
    phase: 'current',
    beforeText: excerpts[excerpts.length - 1]!,
    afterText: excerpts[0]!,
    sourceRefs: refs.length > 0 ? [refs[0]!] : [],
  });
  return [first, second].filter((r): r is NonNullable<typeof r> => Boolean(r));
}
