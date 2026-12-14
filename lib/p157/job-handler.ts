import 'server-only';
import type { P15JobRow } from '@/lib/db/schema';
import { generateReview, periodKeyOf } from '@/lib/p15/review-service';
import { runTopicDiscovery } from './discover';
import type { DiscoveryScope } from './sources';

/** 任务执行分派：只处理白名单类型，不在日志中输出用户原文或密钥。 */
export async function executeP157Job(job: P15JobRow, signal: AbortSignal): Promise<{ resultRef?: string; reason?: string }> {
  const input = job.inputJson ?? {};
  if (job.jobType === 'review') {
    const from = String(input.from ?? '');
    const to = String(input.to ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      throw new Error('回顾任务参数不合法');
    }
    const result = await generateReview(
      job.ownerId,
      {
        from,
        to,
        ...(Array.isArray(input.entryTypes) ? { entryTypes: input.entryTypes.map(String) } : {}),
        ...(typeof input.maxSources === 'number' ? { maxSources: input.maxSources } : {}),
      },
      periodKeyOf(from, to, (input.granularity as 'week' | 'month' | 'custom') ?? 'custom'),
      {
        ...(input.mode === 'ai' ? { mode: 'ai' as const } : { mode: 'rule' as const }),
        ...(input.force === true ? { force: true } : {}),
        jobId: job.id,
        signal,
      },
    );
    return { resultRef: result.review.id, ...(result.reason ? { reason: result.reason } : {}) };
  }
  if (job.jobType === 'topic_discovery') {
    const scope: DiscoveryScope = {};
    if (typeof input.from === 'string') scope.from = input.from;
    if (typeof input.to === 'string') scope.to = input.to;
    if (typeof input.keyword === 'string') scope.keyword = input.keyword;
    if (Array.isArray(input.sourceTypes)) scope.sourceTypes = input.sourceTypes.map(String) as DiscoveryScope['sourceTypes'];
    if (typeof input.limitPerType === 'number') scope.limitPerType = input.limitPerType;
    if (input.includeInsights === true) scope.includeInsights = true;
    const result = await runTopicDiscovery({
      ownerId: job.ownerId,
      scope,
      ...(input.mode === 'ai' ? { mode: 'ai' as const } : { mode: 'rule' as const }),
      idempotencyKey: job.idempotencyKey,
      jobId: job.id,
      signal,
    });
    return { resultRef: result.runId, reason: result.reason };
  }
  // growth / topic_candidate 目前仍为同步链路；任务保留状态但不冒充已异步执行。
  return { reason: '该任务类型暂无异步执行器，未产生结果' };
}
