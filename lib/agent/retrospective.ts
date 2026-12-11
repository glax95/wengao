/**
 * AI 作品复盘（P3，文档二第四/五节）。
 *
 * 纪律：
 * - 事实陈述只来自作者补录/导入的真实指标（source=manual|file），绝不编造平台数字；
 * - 没有任何指标时明确说「没有数据，无法复盘」，不写过不过、不打分；
 * - 模型未配置/失败/额度不足时降级为「基于指标的客观摘要」，不冒充 AI 分析；
 * - 不给综合分（文档二明确反对给文章打总分）；
 * - 分析结论如反向沉淀为素材卡，一律标 source=ai，并带 work 出处，不与作者原话混。
 */

import { isConfigured, type LLMConfig } from '@/lib/llm/client';
import { invokeModel } from '@/lib/llm/invoke';
import type { WorkMetricRow, WorkRow } from '@/lib/db/schema';

export type RetrospectiveResult = {
  text: string;
  degraded: boolean;
  reason: string | null;
  /** 是否有可依据的真实指标 */
  hasData: boolean;
  /** P6.1：落库失败时由路由调用；invokeModel 的 refund 幂等 */
  refund?: () => Promise<void>;
};

/**
 * 数字白名单：只认指标值里真实出现过的百分号数字与三位以上数字。
 * 模型若在分析里写出未补录的百分比/大数（如「点击率提升 30%」而作者没补录），
 * 视为编造平台数据，整段分析不采纳——不靠提示词自觉，靠这里硬拦。
 * 「第一点 / 两个建议」这类中文序数和小数字不受影响。
 */
export function containsFabricatedNumber(analysis: string, metrics: WorkMetricRow[]): boolean {
  const allowed = new Set<string>();
  for (const m of metrics) {
    for (const token of m.value.match(/\d+(?:\.\d+)?%?/g) ?? []) allowed.add(token);
  }
  for (const token of analysis.match(/\d+(?:\.\d+)?%?/g) ?? []) {
    const suspicious = token.endsWith('%') || token.replace(/\D/g, '').length >= 3;
    if (suspicious && !allowed.has(token)) return true;
  }
  return false;
}

/** 事实摘要：只把真实指标逐条列出，不解读、不打分。 */
export function factSummary(work: WorkRow, metrics: WorkMetricRow[]): string {
  if (metrics.length === 0) {
    return `《${work.title}》还没有补录任何平台数据，无法做表现分析。你可以手动补录或从平台导出文件导入，我会基于真实数据复盘——不会替你编数字。`;
  }
  const byPlatform = new Map<string, string[]>();
  for (const m of metrics) {
    const list = byPlatform.get(m.platform) ?? [];
    const origin = m.source === 'file' ? '文件导入' : m.source === 'manual' ? '手动补录' : '来源未知';
    list.push(`${m.metric}=${m.value}（来源：${origin}）`);
    byPlatform.set(m.platform, list);
  }
  const lines = [...byPlatform.entries()].map(
    ([platform, items]) => `- ${platform}：${items.join('；')}`,
  );
  return (
    `《${work.title}》已补录的真实数据（共 ${metrics.length} 项，跨平台口径不同，不能直接横向比较）：\n` +
    `${lines.join('\n')}\n以上全部来自你补录的数据，我没有添加任何平台数字。`
  );
}

/**
 * 生成复盘。config 为空或调用失败时返回基于真实指标的客观摘要（degraded），
 * 绝不返回预设的「AI 分析」冒充模型输出。
 */
export async function generateRetrospective(input: {
  work: WorkRow;
  metrics: WorkMetricRow[];
  config: LLMConfig | null;
  /** P6.1：审计与配额归属；旧调用方可省略，回退到作品自身的 owner/project */
  ownerId?: string;
  projectId?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<RetrospectiveResult> {
  const facts = factSummary(input.work, input.metrics);
  if (input.metrics.length === 0) {
    return { text: facts, degraded: true, reason: '没有可依据的真实指标', hasData: false };
  }
  if (!isConfigured(input.config)) {
    return {
      text: `${facts}\n\n（模型未接入，以上仅为数据摘要，未生成 AI 分析。）`,
      degraded: true,
      reason: '模型未配置',
      hasData: true,
    };
  }
  const config = input.config;
  if (!config) {
    return { text: facts, degraded: true, reason: '模型未配置', hasData: true };
  }
  const prompt =
    `下面是作者亲自补录的作品数据，请用中文写一段 300–500 字的复盘。\n` +
    `硬性规则：\n` +
    `1. 只能引用下面出现过的数字，不得新增任何阅读/点赞/转化数字；\n` +
    `2. 不同平台口径不同，不要跨平台直接比较；\n` +
    `3. 不要给综合分或评级，只说表现、可复盘的假设、下一次的具体创作建议；\n` +
    `4. 数据不足处明说「数据不足，无法判断」，不要硬下结论。\n\n${facts}`;
  // P6.1：占额、重试、逐次审计与失败退款全部复用 invokeModel，
  // 不再在路由里另占一次额度，避免同一请求被扣两遍。
  const invoked = await invokeModel({
    ownerId: input.ownerId ?? input.work.ownerId,
    projectId: input.projectId ?? input.work.projectId,
    purpose: 'retrospective',
    config,
    messages: [
      {
        role: 'system',
        content: '你是写作复盘助手。只依据作者提供的真实数据分析，不编造数字，不打综合分，不给跨平台比较结论。',
      },
      { role: 'user', content: prompt },
    ],
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (invoked.kind !== 'success') {
    const reason = invoked.errorKind === 'rate' ? '额度不足' : invoked.reason ?? '模型调用失败';
    return {
      text: `${facts}\n\n（AI 分析未完成：${reason}。以上仅为真实数据摘要，未生成分析。）`,
      degraded: true,
      reason,
      hasData: true,
      refund: invoked.refund,
    };
  }
  // 数据层硬闸门：分析里出现未补录的指标数字，一律不采纳，降级为数据摘要。
  if (containsFabricatedNumber(invoked.text, input.metrics)) {
    await invoked.markBusinessInvalid('复盘分析引用了未补录数字');
    return {
      text: `${facts}\n\n（AI 分析引用了未补录的数字，为免编造平台数据，本次未采纳；以上仅为真实数据摘要。）`,
      degraded: true,
      reason: 'AI 输出含未补录的数字',
      hasData: true,
      refund: invoked.refund,
    };
  }
  return {
    text: `${facts}\n\nAI 分析（source=ai）：\n${invoked.text}`,
    degraded: false,
    reason: null,
    hasData: true,
    refund: invoked.refund,
  };
}
