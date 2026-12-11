import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { resolveOwnerConfig } from '@/lib/repo/llm-settings';
import { resolveConfig } from '@/lib/llm/client';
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
  // P6.1：占额/审计/退款统一交给 invokeModel；无数据或未配置时引擎直接降级，不扣额。
  let result;
  try {
    result = await generateRetrospective({
      ownerId,
      projectId: work.projectId,
      work,
      metrics,
      config,
    });
  } catch {
    return NextResponse.json({ error: '复盘失败，请稍后重试' }, { status: 500 });
  }

  // 退款边界：只有「正文没存上」才退。模型真调用了但正文落库失败，用户重试会二次扣额。
  // invokeModel 的 refund 幂等，降级路径已退过时再调用没有副作用。
  let saved = false;
  let sunkCard = false;
  // 无数据时不留正文：返回提示即可，避免前端把「无法复盘」误显示成「已复盘」。
  if (result.hasData) {
    try {
      await saveRetrospective(ownerId, workId, result.text);
      saved = true;
    } catch {
      await result.refund?.().catch((err) => console.error('[retrospective] 正文落库失败后退款异常', err));
      return NextResponse.json({ error: '复盘结果保存失败，请稍后重试' }, { status: 500 });
    }
  }
  // 反向沉淀：只有真正拿到 AI 分析（非降级、有数据）才落卡，避免把数据摘要当洞察。
  // 这是可选副作用：正文已经保存，这里失败既不退款（否则分析白拿）也不把整体误报为失败。
  if (!result.degraded && result.hasData) {
    const insight = result.text.split('AI 分析（source=ai）：')[1]?.trim() ?? '';
    if (insight) {
      try {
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
      } catch (err) {
        console.error('[retrospective] 复盘洞察反向沉淀失败，正文已保存，不退额度', err);
      }
    }
  }

  return NextResponse.json({
    retrospective: result.text,
    degraded: result.degraded,
    reason: result.reason,
    hasData: result.hasData,
    saved,
    sunkCard,
  });
}
