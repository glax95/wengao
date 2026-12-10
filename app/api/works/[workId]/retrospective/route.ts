import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { resolveOwnerConfig } from '@/lib/repo/llm-settings';
import { resolveConfig } from '@/lib/llm/client';
import { consumeQuota, refundQuota } from '@/lib/llm/quota';
import {
  getWork,
  listWorkMetrics,
  saveRetrospective,
} from '@/lib/repo/growth';
import { addIdeaCard } from '@/lib/repo/conversation';
import { generateRetrospective } from '@/lib/agent/retrospective';

/**
 * AI 作品复盘（P3）：POST 触发。
 * - 只用作者补录的真实指标；无数据明说、不扣配额、不编造；
 * - 模型未配置/额度不足/调用失败：降级为客观数据摘要，不冒充 AI 分析；
 * - 非降级的 AI 分析反向沉淀为 source=ai 的思想素材卡，带 work 出处，不与原话混。
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ workId: string }> };

export async function POST(_request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { workId } = await params;

  let work;
  let metrics;
  try {
    [work, metrics] = await Promise.all([
      getWork(ownerId, workId),
      listWorkMetrics(ownerId, workId),
    ]);
  } catch {
    return NextResponse.json({ error: '找不到这件作品' }, { status: 404 });
  }

  const config = await resolveOwnerConfig(ownerId).catch(() => resolveConfig());
  // 只有真的要调模型时才占额度；无数据或没配置都不扣。
  // 一次请求只退一次，退到扣减当日；降级、失败、数字校验未采纳都必须退还。
  let effectiveConfig = config;
  let quotaExhausted = false;
  let quotaConsumed = false;
  let consumedDay = '';
  if (config && metrics.length > 0) {
    const quota = await consumeQuota(ownerId, config.provider);
    consumedDay = quota.day;
    if (!quota.allowed) {
      effectiveConfig = null;
      quotaExhausted = true;
    } else {
      quotaConsumed = true;
    }
  }
  // 一次请求最多退一次；退款失败不吞掉，留痕以便运维补退。
  // refundQuota 用 GREATEST 下限保护，重复退不会扣成负数；这里置位只为避免同请求多次触发。
  let refunded = false;
  const refundOnce = async () => {
    if (refunded || !quotaConsumed || !config) return;
    refunded = true;
    try {
      await refundQuota(ownerId, config.provider, consumedDay);
    } catch (err) {
      console.error('[retrospective] 配额退还失败，需人工补退', {
        ownerId,
        provider: config.provider,
        day: consumedDay,
        err,
      });
    }
  };

  let result;
  try {
    result = await generateRetrospective({ work, metrics, config: effectiveConfig });
  } catch {
    await refundOnce();
    return NextResponse.json({ error: '复盘失败，请稍后重试' }, { status: 500 });
  }
  if (result.degraded) await refundOnce();

  // 落库与反向沉淀也要覆盖：模型真调用了但结果没存上，用户重试会二次扣额，同样退还。
  let saved = false;
  let sunkCard = false;
  try {
    // 无数据时不留正文：返回提示即可，避免前端把「无法复盘」误显示成「已复盘」。
    if (result.hasData) {
      await saveRetrospective(ownerId, workId, result.text);
      saved = true;
    }
    // 反向沉淀：只有真正拿到 AI 分析（非降级、有数据）才落卡，避免把数据摘要当洞察。
    if (!result.degraded && result.hasData) {
      const insight = result.text.split('AI 分析（source=ai）：')[1]?.trim() ?? '';
      if (insight) {
        await addIdeaCard({
          ownerId,
          projectId: work.projectId,
          tag: '复盘洞察',
          content: insight.slice(0, 2000),
          source: 'ai',
          sourceRef: `work:${work.id}`,
          supports: `作品《${work.title}》复盘`,
        });
        sunkCard = true;
      }
    }
  } catch {
    await refundOnce();
    return NextResponse.json({ error: '复盘结果保存失败，请稍后重试' }, { status: 500 });
  }
  // 额度耗尽时 generateRetrospective 因 config=null 会说「模型未配置」，这里纠正为真实原因。
  const reason = quotaExhausted ? '额度不足' : result.reason;

  return NextResponse.json({
    retrospective: result.text,
    degraded: result.degraded,
    reason,
    hasData: result.hasData,
    saved,
    sunkCard,
  });
}
