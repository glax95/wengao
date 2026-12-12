import 'server-only';
import { and, eq, gte, lte } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { llmCalls } from '@/lib/db/schema';
import { assertOwnsProject } from '@/lib/repo/writing';
import { aggregateRoleCosts, type RoleCostAggregate } from '@/lib/agent/cost';

/**
 * P9.6 成本统计仓储：按角色聚合调用次数、真实 token、耗时与供应商/模型。
 * 只读安全字段，不返回 promptHash、params、usage 明细或任何凭证；不编造金额。
 * 指定 projectId 时先校验 owner 归属，防止跨用户统计泄露。
 */
export type RoleCostQuery = {
  projectId?: string;
  from?: Date;
  to?: Date;
};

export async function roleCostSummary(ownerId: string, query: RoleCostQuery = {}): Promise<RoleCostAggregate[]> {
  if (query.projectId) {
    const owns = await assertOwnsProject(ownerId, query.projectId);
    if (!owns) throw new Error('找不到这本稿子');
  }
  const filters = [eq(llmCalls.ownerId, ownerId)];
  if (query.projectId) filters.push(eq(llmCalls.projectId, query.projectId));
  if (query.from) filters.push(gte(llmCalls.createdAt, query.from));
  if (query.to) filters.push(lte(llmCalls.createdAt, query.to));

  const rows = await db
    .select({
      agentRole: llmCalls.agentRole,
      status: llmCalls.status,
      tokenEstimate: llmCalls.tokenEstimate,
      latencyMs: llmCalls.latencyMs,
      provider: llmCalls.provider,
      model: llmCalls.model,
    })
    .from(llmCalls)
    .where(and(...filters));
  return aggregateRoleCosts(rows);
}
