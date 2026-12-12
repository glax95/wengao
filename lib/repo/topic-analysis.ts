import 'server-only';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db/client';
import { ruleApplicabilities, topicAnalysisRuns, topics } from '@/lib/db/schema';
import type { RuleStage } from '@/lib/standard/rules';
import { ensureRuleCatalog, scopeMatches } from '@/lib/p11/rule-resolver';
import { TOPIC_RULE_MAP, type TopicProposal, validateTopicProposal } from '@/lib/p12/topic-rubric';

export class TopicAnalysisError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TopicAnalysisError';
  }
}

export type TopicEffectiveRule = {
  ruleId: string;
  version: string;
  contentHash: string;
  strength: 'hard' | 'soft';
  canDisable: boolean;
  reason: string;
};

/** 选题阶段规则解析：只读 rule_applicabilities（唯一规则库），不建第二套表。 */
export async function resolveTopicRules(
  ownerId: string,
  stage: RuleStage,
): Promise<TopicEffectiveRule[]> {
  // 旧作者可能从未初始化过 P11.2 规则适用范围；按作者惰性补种子（幂等），
  // 否则选题阶段解析为空，规则不会在正确的阶段生效。
  await ensureRuleCatalog(ownerId);
  const apps = await db
    .select()
    .from(ruleApplicabilities)
    .where(eq(ruleApplicabilities.ownerId, ownerId));
  const result: TopicEffectiveRule[] = [];
  for (const app of apps) {
    if (!scopeMatches(app.stageScope, stage)) continue;
    const mapped = TOPIC_RULE_MAP[app.ruleId];
    if (mapped && mapped.stage !== stage && app.stageScope.length === 0) continue;
    result.push({
      ruleId: app.ruleId,
      version: app.version,
      contentHash: app.contentHash,
      strength: app.strength as 'hard' | 'soft',
      canDisable: app.canDisable,
      reason: app.sourceType === 'system' && app.strength === 'hard'
        ? '系统硬安全规则，选题阶段始终生效'
        : `选题阶段 ${stage} 适用范围命中（版本 ${app.version}）`,
    });
  }
  return result;
}

/** 落库一次分析：规则版本随运行冻结，提案不覆盖 Topic.raw_input。 */
export async function saveTopicAnalysis(input: {
  ownerId: string;
  topicId: string;
  stage: RuleStage;
  proposal: unknown;
  rules: TopicEffectiveRule[];
  promptVersion: string;
  modelName: string;
  turns?: number;
  /** 模型提案必须给出核心问题；确定性整理允许留空并追问。 */
  requireCoreQuestion?: boolean;
}): Promise<{ id: string; proposal: TopicProposal }> {
  const [topic] = await db
    .select({ id: topics.id })
    .from(topics)
    .where(and(eq(topics.id, input.topicId), eq(topics.ownerId, input.ownerId)))
    .limit(1);
  if (!topic) throw new TopicAnalysisError('找不到这条选题');

  const parsed = validateTopicProposal(input.proposal, {
    requireCoreQuestion: input.requireCoreQuestion ?? true,
  });
  if (!parsed.ok) throw new TopicAnalysisError(parsed.reason);
  const proposal: TopicProposal = {
    ...parsed.proposal,
    appliedRuleRefs: input.rules.map((r) => ({
      ruleId: r.ruleId,
      version: r.version,
      contentHash: r.contentHash,
      stage: input.stage,
    })),
  };

  const [run] = await db
    .insert(topicAnalysisRuns)
    .values({
      ownerId: input.ownerId,
      topicId: input.topicId,
      stage: input.stage,
      proposalJson: proposal as unknown as Record<string, unknown>,
      appliedRules: proposal.appliedRuleRefs,
      promptVersion: input.promptVersion,
      modelName: input.modelName,
      turns: input.turns ?? 1,
      status: 'done',
    })
    .returning({ id: topicAnalysisRuns.id });
  if (!run) throw new TopicAnalysisError('分析运行落库失败');
  return { id: run.id, proposal };
}

/** 列出某选题的分析记录，只读且 owner 隔离。 */
export async function listTopicAnalyses(ownerId: string, topicId: string) {
  return db
    .select()
    .from(topicAnalysisRuns)
    .where(and(eq(topicAnalysisRuns.ownerId, ownerId), eq(topicAnalysisRuns.topicId, topicId)))
    .orderBy(desc(topicAnalysisRuns.createdAt));
}

const feedSchema = z.object({
  question: z.string().trim().min(1).max(2000),
  answer: z.string().trim().min(1).max(4000),
});

/** 作者回答只作为新输入，不直接写回原文。 */
export function parseFollowUp(raw: unknown): { question: string; answer: string } {
  const parsed = feedSchema.safeParse(raw);
  if (!parsed.success) throw new TopicAnalysisError(parsed.error.issues[0]?.message ?? '追问格式不对');
  return parsed.data;
}
