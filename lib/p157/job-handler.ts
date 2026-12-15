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
    if (typeof input.page === 'number') scope.page = input.page;
    if (typeof input.includeInsights === 'boolean') scope.includeInsights = input.includeInsights;
    const sourceEventIds = Array.isArray(input.sourceEventIds)
      ? input.sourceEventIds.map(String).filter((id) => /^[0-9a-f-]{36}$/i.test(id))
      : [];
    const result = await runTopicDiscovery({
      ownerId: job.ownerId,
      scope,
      ...(input.mode === 'ai' ? { mode: 'ai' as const } : { mode: 'rule' as const }),
      idempotencyKey: job.idempotencyKey,
      jobId: job.id,
      ...(sourceEventIds.length > 0 ? { sourceEventIds } : {}),
      ...(typeof input.checkpointCursor === 'string' ? { checkpointCursor: input.checkpointCursor } : {}),
      signal,
    });
    return { resultRef: result.runId, reason: result.reason };
  }
  // §2.6#10：无执行器的类型必须明确失败，绝不能被 Worker 标成 done 冒充已执行。
  throw new Error(`任务类型 ${job.jobType} 没有异步执行器，未产生结果`);
}
