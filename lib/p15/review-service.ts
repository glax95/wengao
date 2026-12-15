import 'server-only';
import { resolveOwnerConfig } from '@/lib/repo/llm-settings';
import {
  createReviewAtomic,
  finalizeReviewStatus,
  getLatestReview,
  saveInsights,
  type GenerateReviewResult,
} from '@/lib/repo/thought-reviews';
import { loadReviewSources, buildRuleInsights, type ReviewScope } from './rule-review';
import { verifyEvidence } from './evidence';
import { generateInsightDrafts, INSIGHT_PROMPT_VERSION } from './insight-generation';
import type { LLMConfig } from '@/lib/llm/client';

/**
 * P15.1 回顾生成编排（§24.1/§24.5）：
 * - 默认规则型（零模型调用）；mode='ai' 且模型已配置时才做深度回顾；
 * - 先查 fingerprint + configVersion 缓存，来源未变直接复用旧版本，不重复调用模型；
 * - 来源变化生成新版本，旧版保留；模型不可用降级为规则型并如实标注 reason。
 */

const RULE_CONFIG = 'p15.1-rule-v1';
const AI_CONFIG = `p15.1-ai:${INSIGHT_PROMPT_VERSION}`;

export type GenerateReviewOptions = {
  mode?: 'rule' | 'ai';
  force?: boolean;
  /** 测试可注入模型配置；生产走 owner 设置解析 */
  config?: LLMConfig | null;
  fetchImpl?: typeof fetch | undefined;
  signal?: AbortSignal | undefined;
  jobId?: string | undefined;
};

export function periodKeyOf(from: string, to: string, granularity: 'week' | 'month' | 'custom' = 'custom'): string {
  if (granularity === 'week') return `week:${from}:${to}`;
  if (granularity === 'month') return `month:${from.slice(0, 7)}`;
  return `custom:${from}:${to}`;
}

/** 生成或复用一次思想回顾。 */
export async function generateReview(
  ownerId: string,
  scope: ReviewScope,
  periodKey: string,
  options: GenerateReviewOptions = {},
): Promise<GenerateReviewResult & { reason: string }> {
  const mode = options.mode ?? 'rule';
  const configVersion = mode === 'ai' ? AI_CONFIG : RULE_CONFIG;

  // 指纹缓存：来源未变 + 配置版本相同 → 复用最新版本（规则与 AI 不互相串用）。
  const cached = await getLatestReview(ownerId, periodKey);
  const loaded = await loadReviewSources(ownerId, scope);
  // partial / failed 是未完成版本，绝不能被当成缓存复用；重试应生成新版本，
  // 旧版本保留作为历史，洞察按 review_id + dedupeKey 唯一，不会重复插进同一版本。
  const cachedReady = cached && (cached.review.status === 'done' || cached.review.status === 'degraded');
  if (cachedReady && cached && !options.force &&
      cached.review.sourceFingerprint === loaded.fingerprint &&
      cached.review.configVersion === configVersion) {
    const insights = cached.insights;
    return {
      review: cached.review,
      insights,
      created: false,
      reusedByFingerprint: true,
      degraded: cached.review.status === 'degraded',
      reason: '',
    };
  }

  // 没有来源：如实返回 degraded 空回顾，不编造洞察。
  if (loaded.sources.length === 0) {
    const review = await createReviewAtomic({
      ownerId,
      periodKey,
      scopeJson: scope as unknown as Record<string, unknown>,
      sourceIds: [],
      sourceFingerprint: loaded.fingerprint,
      sourceVersions: [],
      configVersion,
      modelName: '',
      promptVersion: '',
      status: 'degraded',
      ...(options.jobId ? { jobId: options.jobId } : {}),
    });
    return { review, insights: [], created: true, reusedByFingerprint: false, degraded: true, reason: '该周期没有可分析的记录' };
  }

  const verified = await verifyEvidence(ownerId, loaded.sources.map((s) => s.ref));
  const valid = verified.valid;

  let drafts = buildRuleInsights(loaded);
  let degraded = false;
  let reason = '';
  let modelName = '';
  let promptVersion = '';

  if (mode === 'ai') {
    const config = options.config !== undefined ? options.config : await resolveOwnerConfig(ownerId);
    const generated = await generateInsightDrafts({
      ownerId,
      sources: loaded.sources,
      verified: valid,
      period: periodKey,
      config,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (generated.drafts.length > 0) {
      // AI 成功：把规则型作为基线补充，但同 dedupeKey 由数据库唯一键去重。
      drafts = [...generated.drafts, ...drafts];
      modelName = generated.model;
      promptVersion = generated.promptVersion;
    } else {
      // 模型未配置/失败/门禁不过：用规则型兜底，并明确标降级，绝不冒充 AI。
      degraded = true;
      reason = generated.reason || 'AI 回顾未完成，已用规则型基础回顾代替';
    }
  }

  // P16 §2.7：落库前检查取消——模型返回后、写库前取消的，不产生任何部分结果。
  if (options.signal?.aborted) throw new Error('任务已取消');

  // P16 §2.8：先以 partial（生成中）落版本，洞察写入成功后再定稿。
  // 中途失败停在 partial，不把未完整保存的洞察显示成 done；重试靠 dedupeKey 不重复插入。
  const review = await createReviewAtomic({
    ownerId,
    periodKey,
    scopeJson: scope as unknown as Record<string, unknown>,
    sourceIds: valid.map((v) => v.id),
    sourceFingerprint: loaded.fingerprint,
    sourceVersions: valid.map((v) => ({ id: v.id, type: v.type, textHash: v.textHash })),
    configVersion,
    modelName,
    promptVersion,
    status: 'partial',
    ...(options.jobId ? { jobId: options.jobId } : {}),
  });
  let saved;
  try {
    saved = await saveInsights(ownerId, review.id, drafts);
  } catch (error) {
    await finalizeReviewStatus({
      ownerId, reviewId: review.id, status: 'failed',
      errorKind: error instanceof Error ? error.message.slice(0, 80) : '洞察保存失败',
    }).catch(() => undefined);
    throw error;
  }
  const finalStatus = degraded || saved.skipped > 0 ? 'degraded' : 'done';
  const finalized = await finalizeReviewStatus({
    ownerId, reviewId: review.id, status: finalStatus,
    ...(saved.skipped > 0 && !degraded ? { errorKind: `${saved.skipped} 条洞察未通过来源/措辞校验` } : {}),
  });
  if (saved.skipped > 0 && !reason) reason = `${saved.skipped} 条洞察未通过校验，未写入`;
  return {
    review: finalized,
    insights: saved.rows,
    created: true,
    reusedByFingerprint: false,
    degraded: degraded || saved.skipped > 0,
    reason,
  };
}
