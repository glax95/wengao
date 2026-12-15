import 'server-only';
import { getActiveInterview } from '@/lib/repo/interview-sessions';
import { listInterviewCandidates, listInterviewRawAnswers } from '@/lib/repo/interview-candidates';
import { getTopic } from '@/lib/repo/topics';
import { saveTopicInterviewSummary } from '@/lib/repo/topic-interview-summaries';
import type { TopicInterviewSummaryRow } from '@/lib/db/schema';

/**
 * P16 §8.4：采访小结严格分层，只做规则派生，不调用模型冒充 AI。
 * 小结不覆盖问题、回答与素材候选；作者确认状态单独保存。
 */
export async function generateTopicInterviewSummary(input: {
  ownerId: string;
  projectId: string;
  topicId: string;
  sessionId?: string | undefined;
  requestKey: string;
}): Promise<TopicInterviewSummaryRow> {
  const topic = await getTopic(input.ownerId, input.topicId);
  if (!topic) throw new Error('找不到这条选题');
  if (topic.scopeProjectId && topic.scopeProjectId !== input.projectId) {
    throw new Error('这条选题属于另一本稿子');
  }
  const scope = { type: 'topic' as const, id: input.topicId };
  const active = await getActiveInterview(input.ownerId, input.projectId, scope).catch(() => null);
  const candidates = await listInterviewCandidates(input.ownerId, input.projectId, 'all', input.topicId);
  const rawAnswers = await listInterviewRawAnswers(
    input.ownerId,
    input.projectId,
    candidates.map((c) => c.sourceMessageId),
  );

  const asked = active?.questions ?? [];
  const openGaps = [...new Set([
    ...topic.evidenceGaps,
    ...asked.filter((q) => q.status === 'skipped').map((q) => q.gapType).filter(Boolean),
  ])];
  const confirmedFields = new Set(topic.ownerConfirmedFields);
  const angleIsConfirmed = confirmedFields.has('coreAngle');
  const quoteText = (text: string, max = 240) => text.replace(/\s+/g, ' ').trim().slice(0, max);

  const payload = {
    versionLabel: 'p16-rule-summary-v1',
    topic: {
      id: topic.id,
      title: topic.title,
      coreQuestion: topic.coreQuestion,
      confirmedAngle: angleIsConfirmed ? topic.coreAngle : '',
    },
    authorQuotes: rawAnswers.map((m) => ({
      text: quoteText(m.content, 500),
      sourceType: 'message',
      sourceId: m.id,
      layer: 'author_quote',
    })),
    confirmedMaterials: candidates
      .filter((c) => c.status === 'confirmed')
      .map((c) => ({
        text: quoteText(c.content, 500),
        materialKind: c.materialKind,
        sourceType: 'interview_candidate',
        sourceId: c.id,
        sourceMessageId: c.sourceMessageId,
        sourceQuestionId: c.questionId,
        sessionId: c.sessionId,
        topicId: c.topicId,
        layer: 'author_confirmed',
      })),
    pendingCandidates: candidates
      .filter((c) => c.status === 'pending')
      .map((c) => ({
        text: quoteText(c.content, 500),
        excerpt: quoteText(c.quote, 240),
        materialKind: c.materialKind,
        sourceType: 'interview_candidate',
        sourceId: c.id,
        sourceMessageId: c.sourceMessageId,
        layer: 'ai_extracted_unconfirmed',
      })),
    externalToVerify: topic.sourceRefs.map((ref) => ({
      ref,
      layer: 'external_unverified',
      note: '来源位置仅作索引，内容真伪仍待核验',
    })),
    aiHypotheses: angleIsConfirmed || !topic.coreAngle
      ? []
      : [{ text: topic.coreAngle, layer: 'ai_hypothesis', note: 'AI 角度，作者未确认' }],
    openGaps,
    suggestedStructure: topic.evidenceGaps.length > 0
      ? ['先交代读者处境', '再给作者原话与具体经历', '逐条回应证据缺口', '最后写清适用边界']
      : ['先交代读者处境', '给作者原话与具体经历', '写清适用边界'],
    coverage: {
      asked: asked.length,
      answered: asked.filter((q) => q.status === 'answered').length,
      skipped: asked.filter((q) => q.status === 'skipped').length,
      confirmed: candidates.filter((c) => c.status === 'confirmed').length,
      pending: candidates.filter((c) => c.status === 'pending').length,
      rejected: candidates.filter((c) => c.status === 'rejected').length,
    },
    honestNote: '这是规则派生的小结，不等于作者认可；原始回答与候选历史均未改写。',
  };

  return saveTopicInterviewSummary({
    ownerId: input.ownerId,
    projectId: input.projectId,
    topicId: input.topicId,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(active ? { sessionId: active.session.id } : {}),
    payloadJson: payload,
    modelStatus: 'rule',
    promptVersion: 'p16-rule-summary-v1',
    requestKey: input.requestKey,
    status: 'draft',
  });
}
