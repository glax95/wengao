import 'server-only';
import { db } from '@/lib/db/client';
import { beginDiscoveryRun, finishDiscoveryRun } from '@/lib/repo/topic-discovery';
import { listTopics } from '@/lib/repo/topics';
import { saveDiscoveryCandidates } from '@/lib/repo/p157-candidates';
import { p157ScanReports } from '@/lib/db/schema';
import {
  collectDiscoverySources, listPendingSourceEvents, markSourceEventsProcessed, type DiscoveryScope,
} from './sources';
import { ruleDiscover } from './rule-discovery';
import { aiDiscover, DISCOVERY_PROMPT_VERSION } from './ai-discovery';
import { normalizeQuestion } from './text';
import type { DiscoveryCandidate, DiscoveryModelStatus, DiscoveryResult, ScanReport } from './types';

/** 与正式选题去重时只比语义骨架，不被标题措辞差异绕过。 */
function dedupeText(value: string): string {
  return value.replace(/[\s，。、：:？?「」『』]/g, '').trim();
}

/**
 * P16 阶段 1 选题发现编排：
 * - mode='ai'：AI 直接分析全部授权来源，不以规则层先产出候选为前提（§2.1）；
 * - 规则发现作为独立基线，与 AI 结果合并，二者保留 origin/themeKey；
 * - modelStatus/degradedReason 贯穿到结果与扫描报告，AI 零候选/失败绝不显示成成功；
 * - 复用 P12 topic_discovery_runs 记录每轮范围与统计。
 */
export async function runTopicDiscovery(input: {
  ownerId: string;
  scope?: DiscoveryScope | undefined;
  mode?: 'rule' | 'ai' | undefined;
  idempotencyKey: string;
  jobId?: string | undefined;
  /** 后台增量任务的事件窗口；完成后只消费本批次，不影响其他 owner 或其他待办。 */
  sourceEventIds?: string[] | undefined;
  checkpointCursor?: string | undefined;
  signal?: AbortSignal | undefined;
}): Promise<DiscoveryResult & { runId: string; created: number; updated: number }> {
  const scope = input.scope ?? {};
  const mode = input.mode ?? 'rule';
  const promptVersion = mode === 'ai' ? DISCOVERY_PROMPT_VERSION : 'p157.1-rule-v1';
  const run = await beginDiscoveryRun({
    ownerId: input.ownerId,
    requestKey: input.idempotencyKey,
    focus: scope.keyword ?? '',
    audience: (scope.sourceTypes ?? []).join(','),
    promptVersion,
  });

  try {
    // 全库默认纳入思想洞察（§2.2#8）；只有显式 includeInsights=false 才排除。
    const scanScope: DiscoveryScope = {
      ...scope,
      ...(scope.includeInsights === false ? { includeInsights: false } : { includeInsights: true }),
    };
    const [collected, existingTopics] = await Promise.all([
      collectDiscoverySources(input.ownerId, scanScope),
      listTopics(input.ownerId, { limit: 200 }),
    ]);
    if (input.signal?.aborted) throw new Error('任务已取消');

    // 规则层：独立基线，始终运行（低成本、确定性、无 Key 也能用）。
    const ruled = ruleDiscover(collected.sources);
    let modelStatus: DiscoveryModelStatus = 'rule';
    let degradedReason = '';
    let reason = '';
    let candidates: DiscoveryCandidate[] = [...ruled.candidates];

    // AI 层：独立于规则层运行。mode='ai' 时即使规则零候选也调用模型。
    if (mode === 'ai') {
      const ai = await aiDiscover({
        ownerId: input.ownerId,
        sources: collected.sources,
        keyword: scope.keyword,
        signal: input.signal,
      });
      modelStatus = ai.modelStatus;
      degradedReason = ai.degradedReason;
      reason = ai.reason;
      if (input.signal?.aborted) throw new Error('任务已取消');
      // 合并：保留各自 origin/themeKey，按 dedupeKey 去重（AI 优先展示）。
      const byKey = new Map<string, DiscoveryCandidate>();
      for (const c of [...ai.candidates, ...ruled.candidates]) {
        if (!byKey.has(c.dedupeKey)) byKey.set(c.dedupeKey, c);
      }
      candidates = [...byKey.values()];
    }

    // 与正式选题去重：语义骨架相同视为已存在，不重复推荐。
    const existingKeys = new Set(existingTopics.flatMap((t) => [
      dedupeText(t.coreQuestion), dedupeText(t.title), normalizeQuestion(t.coreQuestion),
    ]).filter(Boolean));
    candidates = candidates.filter((c) => {
      const question = dedupeText(c.coreQuestion);
      const title = dedupeText(c.title);
      const theme = normalizeQuestion(c.coreQuestion);
      if ((question && existingKeys.has(question)) || (title && existingKeys.has(title)) || (theme && existingKeys.has(theme))) {
        return false;
      }
      return true;
    }).slice(0, 8);

    const scan: ScanReport = {
      scanCount: collected.sources.length,
      truncatedTypes: collected.truncatedTypes,
      hasMore: collected.hasMore,
      failedSources: collected.failedSources,
      modelStatus,
      degradedReason,
      scope: scanScope as unknown as Record<string, unknown>,
    };

    // P16 §2.7：写库前最后一道取消检查（覆盖 rule 模式与模型返回后阶段）。
    if (input.signal?.aborted) throw new Error('任务已取消');
    const saved = await saveDiscoveryCandidates(input.ownerId, candidates, {
      runId: run.id,
      ...(input.jobId ? { jobId: input.jobId } : {}),
      promptVersion,
      modelStatus,
      degradedReason,
    });

    // 落扫描报告（审计：真实扫描数/截断/模型状态）。
    await db.insert(p157ScanReports).values({
      ownerId: input.ownerId,
      runId: run.id,
      ...(input.jobId ? { jobId: input.jobId } : {}),
      mode,
      scopeJson: scanScope as unknown as Record<string, unknown>,
      scanCount: scan.scanCount,
      truncatedTypes: scan.truncatedTypes,
      cursorJson: { page: scanScope.page ?? 0, scope: scan.scope },
      failedSources: scan.failedSources,
      modelStatus,
      degradedReason,
    });

    // 后台任务只消费本批次事件；直接扫描保留原有「本轮扫描到什么就消费什么」的兼容路径。
    if (input.sourceEventIds && input.sourceEventIds.length > 0) {
      await markSourceEventsProcessed(input.ownerId, input.sourceEventIds, input.checkpointCursor);
    } else {
      const pending = await listPendingSourceEvents(input.ownerId, 30);
      const collectedKeys = new Set(collected.sources.map((s) => `${s.type}:${s.id}`));
      const consumed = pending
        .filter((e) => collectedKeys.has(`${e.sourceType}:${e.sourceId}`))
        .map((e) => e.id);
      await markSourceEventsProcessed(input.ownerId, consumed, String(scanScope.page ?? 0));
    }

    const finalReason = candidates.length === 0
      ? (reason || ruled.reason || '本轮没有达到质量门槛的新选题')
      : (mode === 'ai' && modelStatus === 'model'
        ? 'AI 独立发现 + 规则基线（均已过证据门禁）'
        : reason || (modelStatus === 'rule' ? '规则发现（未调用模型）' : `规则基线（${degradedReason || 'AI 降级'}）`));

    const result: DiscoveryResult = {
      candidates,
      insufficient: candidates.length === 0,
      reason: finalReason,
      scannedSources: collected.sources.length,
      truncated: collected.truncated,
      modelStatus,
      degradedReason,
      scan,
    };
    await finishDiscoveryRun(input.ownerId, run.id, {
      status: 'done',
      count: candidates.length,
      ...(result.insufficient ? { errorKind: 'insufficient_material' } : {}),
    });
    return { ...result, runId: run.id, created: saved.created, updated: saved.updated };
  } catch (error) {
    const message = error instanceof Error ? error.message : '选题发现失败';
    await finishDiscoveryRun(input.ownerId, run.id, {
      status: message.includes('取消') ? 'cancelled' : 'failed',
      errorKind: message.slice(0, 80),
    });
    throw error;
  }
}
