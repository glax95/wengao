/**
 * P9.6 成本口径（纯函数，无数据库、无网络）。
 *
 * 纪律：没有可信价格表时不编造金额。这里只统计真实 token 用量与可核对的估算，
 * 供应商/模型原样保留，金额一律不产生。token 估算只用于无 usage 的降级场景，
 * 并与真实 usage 分开标记，不能把估算当成供应商账单。
 */

export type UsageValue = Record<string, unknown> | null | undefined;

/** 从模型返回的 usage 中取 token，优先 total_tokens，其次 prompt+completion。取不到返回 0。 */
export function tokensFromUsage(usage: UsageValue): number {
  if (!usage || typeof usage !== 'object') return 0;
  const read = (key: string): number => {
    const raw = usage[key];
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : 0;
  };
  const total = read('total_tokens');
  if (total > 0) return total;
  const prompt = read('prompt_tokens') || read('input_tokens');
  const completion = read('completion_tokens') || read('output_tokens');
  return prompt + completion;
}

/** 极简 token 估算：中日韩字符按 1 token/字，其余按 4 字符 1 token。仅用于无 usage 时的下界估计。 */
export function estimateTokensFromText(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    if (/[\u3400-\u9fff\uf900-\ufaff]/.test(ch)) cjk += 1;
    else other += 1;
  }
  return cjk + Math.ceil(other / 4);
}

export type CostAggregateInput = {
  agentRole: string | null;
  status: string;
  tokenEstimate: number;
  latencyMs: number;
  provider: string;
  model: string;
};

export type RoleCostAggregate = {
  role: string;
  calls: number;
  success: number;
  failed: number;
  tokens: number;
  latencyMs: number;
  providers: string[];
  models: string[];
};

/**
 * 按角色聚合调用审计。只聚合次数/token/耗时/供应商模型，不输出金额，
 * 也不输出 promptHash、params 等可能含敏感信息的字段。
 */
export function aggregateRoleCosts(rows: CostAggregateInput[]): RoleCostAggregate[] {
  const byRole = new Map<string, RoleCostAggregate>();
  for (const row of rows) {
    const role = row.agentRole ?? '未标注角色';
    const acc = byRole.get(role) ?? {
      role, calls: 0, success: 0, failed: 0, tokens: 0, latencyMs: 0, providers: [], models: [],
    };
    acc.calls += 1;
    if (row.status === 'success') acc.success += 1;
    else acc.failed += 1;
    acc.tokens += Math.max(0, Math.trunc(row.tokenEstimate || 0));
    acc.latencyMs += Math.max(0, Math.trunc(row.latencyMs || 0));
    if (row.provider && !acc.providers.includes(row.provider)) acc.providers.push(row.provider);
    if (row.model && !acc.models.includes(row.model)) acc.models.push(row.model);
    byRole.set(role, acc);
  }
  return [...byRole.values()].sort((a, b) => b.calls - a.calls || a.role.localeCompare(b.role));
}
