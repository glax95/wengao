import 'server-only';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { topicDiscoveryRuns, topicRecommendations, topics } from '@/lib/db/schema';
import { canSaveSuggestion, type TopicSuggestion } from '@/lib/p12/topic-discovery';
import { topicDedupeHash } from '@/lib/p12/topic-status';

export class DiscoveryAccessError extends Error {
  constructor(message = '找不到这条推荐') {
    super(message);
    this.name = 'DiscoveryAccessError';
  }
}

/** 同一 (owner, requestKey) 只建一次运行；重试返回既有运行，不重复消耗额度。 */
export async function beginDiscoveryRun(input: {
  ownerId: string;
  requestKey: string;
  focus: string;
  audience: string;
  promptVersion?: string;
}): Promise<{ id: string; reused: boolean }> {
  const [existing] = await db
    .select({ id: topicDiscoveryRuns.id })
    .from(topicDiscoveryRuns)
    .where(and(eq(topicDiscoveryRuns.ownerId, input.ownerId), eq(topicDiscoveryRuns.requestKey, input.requestKey)))
    .limit(1);
  if (existing) return { id: existing.id, reused: true };
  const [run] = await db
    .insert(topicDiscoveryRuns)
    .values({
      ownerId: input.ownerId,
      requestKey: input.requestKey,
      focus: input.focus.slice(0, 200),
      audience: input.audience.slice(0, 200),
      promptVersion: input.promptVersion ?? 'p12.3-deterministic-v1',
      status: 'running',
    })
    .onConflictDoNothing()
    .returning({ id: topicDiscoveryRuns.id });
  if (run) return { id: run.id, reused: false };
  const [race] = await db
    .select({ id: topicDiscoveryRuns.id })
    .from(topicDiscoveryRuns)
    .where(and(eq(topicDiscoveryRuns.ownerId, input.ownerId), eq(topicDiscoveryRuns.requestKey, input.requestKey)))
    .limit(1);
  if (!race) throw new Error('发现任务创建失败');
  return { id: race.id, reused: true };
}

/** 失败与取消都要落明确状态，禁止无限停在 running。 */
export async function finishDiscoveryRun(
  ownerId: string,
  runId: string,
  result: { status: 'done' | 'failed' | 'cancelled'; errorKind?: string; count?: number },
): Promise<void> {
  await db
    .update(topicDiscoveryRuns)
    .set({
      status: result.status,
      errorKind: result.errorKind ?? '',
      resultCount: result.count ?? 0,
      updatedAt: new Date(),
    })
    .where(and(eq(topicDiscoveryRuns.id, runId), eq(topicDiscoveryRuns.ownerId, ownerId)));
}

/** 候选落库：一批一次事务；重跑同 key 不重复插入。 */
export async function saveRecommendations(
  ownerId: string,
  runId: string,
  suggestions: TopicSuggestion[],
): Promise<void> {
  await db.transaction(async (tx) => {
    for (const s of suggestions) {
      await tx.insert(topicRecommendations).values({
        ownerId,
        runId,
        title: s.title.slice(0, 300),
        why: s.why.slice(0, 2000),
        angle: s.angle.slice(0, 2000),
        sourcesJson: s.sources,
        evidenceBaseJson: s.evidenceBase,
        evidenceGapsJson: s.evidenceGaps,
        claimsJson: s.claims,
        suggestedProfilesJson: s.suggestedProfiles,
        status: s.duplicateOf ? 'duplicate' : 'suggested',
        ...(s.duplicateOf ? { duplicateOf: s.duplicateOf } : {}),
      });
    }
  });
}

/** 列出某轮候选，只读且 owner 隔离。 */
export async function listRecommendations(ownerId: string, runId: string) {
  return db
    .select()
    .from(topicRecommendations)
    .where(and(eq(topicRecommendations.ownerId, ownerId), eq(topicRecommendations.runId, runId)))
    .orderBy(desc(topicRecommendations.createdAt));
}

/**
 * 作者保存候选 → 才创建正式 Topic；单事务同时写回 saved_topic_id。
 * 无来源、重复候选一律拒绝；rawInput 由候选的可验证来源说明组成，不伪造作者原话。
 */
export async function saveRecommendationAsTopic(
  ownerId: string,
  recommendationId: string,
): Promise<{ topicId: string }> {
  return db.transaction(async (tx) => {
    const [rec] = await tx
      .select()
      .from(topicRecommendations)
      .where(and(eq(topicRecommendations.id, recommendationId), eq(topicRecommendations.ownerId, ownerId)))
      .limit(1);
    if (!rec) throw new DiscoveryAccessError();
    if (rec.status !== 'suggested') throw new Error('这条推荐已经处理过，不能重复保存');
    const sources = (Array.isArray(rec.sourcesJson) ? rec.sourcesJson : []) as TopicSuggestion['sources'];
    const profiles = rec.suggestedProfilesJson ?? {};
    const check = canSaveSuggestion({
      id: rec.id,
      title: rec.title,
      why: rec.why,
      angle: rec.angle,
      sources,
      evidenceBase: rec.evidenceBaseJson ?? [],
      evidenceGaps: rec.evidenceGapsJson ?? [],
      suggestedProfiles: {
        contentForms: Array.isArray(profiles.contentForms) ? profiles.contentForms as string[] : [],
        purposes: Array.isArray(profiles.purposes) ? profiles.purposes as string[] : [],
        channels: Array.isArray(profiles.channels) ? profiles.channels as string[] : [],
      },
      claims: [],
    });
    if (!check.ok) throw new Error(check.reason);

    const raw = `${rec.title}\n\n推荐依据：${rec.why}\n切入角度：${rec.angle}`;
    const [topic] = await tx
      .insert(topics)
      .values({
        ownerId,
        rawInput: raw.slice(0, 20000),
        title: rec.title,
        status: 'developing',
        sourceType: 'personal_knowledge',
        sourceRefs: sources,
        dedupeHash: topicDedupeHash(raw),
      })
      .returning({ id: topics.id });
    if (!topic) throw new Error('选题创建失败');
    await tx
      .update(topicRecommendations)
      .set({ status: 'saved', savedTopicId: topic.id })
      .where(and(eq(topicRecommendations.id, recommendationId), eq(topicRecommendations.ownerId, ownerId)));
    return { topicId: topic.id };
  });
}

/** 轻量反馈：一次忽略只记一次，不永久解释为用户不喜欢整个主题。 */
export async function feedbackRecommendation(
  ownerId: string,
  recommendationId: string,
  status: 'ignored' | 'suggested',
  feedback: string,
): Promise<void> {
  const [rec] = await db
    .update(topicRecommendations)
    .set({ status, feedback: feedback.slice(0, 500) })
    .where(and(eq(topicRecommendations.id, recommendationId), eq(topicRecommendations.ownerId, ownerId)))
    .returning({ id: topicRecommendations.id });
  if (!rec) throw new DiscoveryAccessError();
}
