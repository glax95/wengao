import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { resolveOwnerConfig } from '@/lib/repo/llm-settings';
import { resolveConfig } from '@/lib/llm/client';
import { consumeQuota } from '@/lib/llm/quota';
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
  let effectiveConfig = config;
  let quotaExhausted = false;
  if (config && metrics.length > 0) {
    const quota = await consumeQuota(ownerId, config.provider);
    if (!quota.allowed) {
      effectiveConfig = null;
      quotaExhausted = true;
    }
  }

  const result = await generateRetrospective({ work, metrics, config: effectiveConfig });
  // 无数据时不留正文：返回提示即可，避免前端把「无法复盘」误显示成「已复盘」。
  if (result.hasData) await saveRetrospective(ownerId, workId, result.text);
  // 额度耗尽时 generateRetrospective 因 config=null 会说「模型未配置」，这里纠正为真实原因。
  const reason = quotaExhausted ? '额度不足' : result.reason;

  // 反向沉淀：只有真正拿到 AI 分析（非降级、有数据）才落卡，避免把数据摘要当洞察。
  let sunkCard = false;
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

  return NextResponse.json({
    retrospective: result.text,
    degraded: result.degraded,
    reason,
    hasData: result.hasData,
    saved: result.hasData,
    sunkCard,
  });
}
