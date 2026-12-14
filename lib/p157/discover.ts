import 'server-only';
import { beginDiscoveryRun, finishDiscoveryRun } from '@/lib/repo/topic-discovery';
import { listTopics } from '@/lib/repo/topics';
import { saveDiscoveryCandidates } from '@/lib/repo/p157-candidates';
import { collectDiscoverySources, listPendingSourceEvents, markSourceEventsProcessed, type DiscoveryScope } from './sources';
import { ruleDiscover } from './rule-discovery';
import { aiDiscover, DISCOVERY_PROMPT_VERSION } from './ai-discovery';
import type { DiscoveryCandidate, DiscoveryResult } from './types';

/** 与正式选题去重时只比语义骨架，不被标题措辞差异绕过。 */
function dedupeText(value: string): string {
  return value.replace(/[\s，。、：:？?「」『』]/g, '').trim();
}

/**
 * P15.7B 选题发现编排（§5.5/§5.11）：
 * - 盘点授权来源 → 规则发现 → 可选 AI 深度解释 → 证据/去重校验 → 保存候选；
 * - 零素材或质量门槛不过时明确返回零候选，不凑数；
 * - 复用 P12 topic_discovery_runs 记录每轮范围与统计，不新建重复 run 表。
 */
export async function runTopicDiscovery(input: {
  ownerId: string;
  scope?: DiscoveryScope | undefined;
  mode?: 'rule' | 'ai' | undefined;
  idempotencyKey: string;
  jobId?: string | undefined;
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
    const [collected, existingTopics] = await Promise.all([
      collectDiscoverySources(input.ownerId, scope),
      listTopics(input.ownerId, { limit: 200 }),
    ]);
    if (input.signal?.aborted) throw new Error('任务已取消');
    const ruleResult = ruleDiscover(collected.sources);
    let candidates: DiscoveryCandidate[] = ruleResult.candidates;

    if (mode === 'ai' && candidates.length > 0) {
      const ai = await aiDiscover({
        ownerId: input.ownerId,
        sources: collected.sources,
        keyword: scope.keyword,
        signal: input.signal,
      });
      const byKey = new Map(candidates.map((c) => [c.dedupeKey, c]));
      for (const c of ai.candidates) {
        if (!byKey.has(c.dedupeKey)) byKey.set(c.dedupeKey, c);
      }
      candidates = [...byKey.values()];
    }

    // 多维去重：已有正式选题的核心问题/标题相同且证据覆盖重合时不重复推荐。
    const existingKeys = new Set(
      existingTopics.flatMap((t) => [dedupeText(t.coreQuestion), dedupeText(t.title)]).filter(Boolean),
    );
    candidates = candidates.filter((c) => {
      const question = dedupeText(c.coreQuestion);
      const title = dedupeText(c.title);
      if ((question && existingKeys.has(question)) || (title && existingKeys.has(title))) return false;
      return true;
    }).slice(0, 8);

    const saved = await saveDiscoveryCandidates(input.ownerId, candidates, {
      runId: run.id,
      ...(input.jobId ? { jobId: input.jobId } : {}),
      promptVersion,
    });

    // 只消费本轮实际扫描到的来源信号；同一来源的旧指纹事件也应结清，
    // 因为本轮已按最新内容重扫。收窄范围时其他来源的待办保持未处理。
    const pending = await listPendingSourceEvents(input.ownerId, 30);
    const collectedKeys = new Set(collected.sources.map((s) => `${s.type}:${s.id}`));
    const consumed = pending
      .filter((e) => collectedKeys.has(`${e.sourceType}:${e.sourceId}`))
      .map((e) => e.id);
    await markSourceEventsProcessed(input.ownerId, consumed);

    const result: DiscoveryResult = {
      candidates,
      insufficient: candidates.length === 0,
      reason: candidates.length === 0
        ? (ruleResult.reason || '本轮没有达到质量门槛的新选题')
        : (mode === 'ai' ? '规则发现 + AI 解释（均已过证据门禁）' : '规则发现（未调用模型）'),
      scannedSources: collected.sources.length,
      truncated: collected.truncated,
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
