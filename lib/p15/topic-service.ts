import 'server-only';
import { createTopic, updateTopic } from '@/lib/repo/topics';
import {
  createCandidate,
  getCandidate,
  listCandidates,
  markCandidateConfirmed,
  markCandidateRejected,
  type CandidateInput,
} from '@/lib/repo/topic-candidates';
import { isContentForm, isChannelFamily, isWritingPurpose } from '@/lib/p11/taxonomy';

/**
 * P15.3 记录→选题智能转化（§26）：
 * - 三条入口共用同一个候选模型：单条记录、多条记录、回顾创作机会；
 * - 候选展示真实来源，作者确认后才调用 P12 createTopic，不重复建选题实体；
 * - 形态/目的/渠道只作为建议写入，不确认成作者字段，不强制唯一；
 * - 一个 Topic 可经现有 deriveTaskFromTopic 创建多个 P11 写作任务（本节不重复实现）。
 */

/** 生成候选（真实来源校验 + 幂等在仓储层完成）。 */
export async function createTopicCandidate(input: CandidateInput) {
  // 建议字段非法值直接拒绝，防止垃圾数据混入 Topic。
  if (input.suggestedForms.some((v) => !isContentForm(v))) return { candidate: null, reason: '内容形态建议不合法' };
  if (input.suggestedChannels.some((v) => !isChannelFamily(v))) return { candidate: null, reason: '渠道建议不合法' };
  if (input.suggestedPurposes.some((v) => !isWritingPurpose(v))) return { candidate: null, reason: '写作目的建议不合法' };
  return createCandidate(input);
}

/** 列出当前作者的全部选题候选（owner 隔离，按创建时间倒序）。 */
export async function listTopicCandidates(ownerId: string) {
  return listCandidates(ownerId);
}

/**
 * 作者确认候选 → 创建 P12 Topic（幂等）。
 * - 已确认候选直接返回其 topicId，不重复创建；
 * - rawInput 用候选标题与理由的真实文本，sourceRefs 写回真实记录引用；
 * - 标题作为作者确认字段，形态/渠道/缺口作为建议写入，不冒充作者签字。
 */
export async function confirmTopicCandidate(ownerId: string, candidateId: string): Promise<{
  topicId: string | null;
  created: boolean;
  reason: string;
}> {
  const candidate = await getCandidate(ownerId, candidateId);
  if (!candidate) return { topicId: null, created: false, reason: '候选不存在或无权访问' };
  if ((candidate.status === 'confirmed' || candidate.status === 'accepted' || candidate.status === 'in_progress') && candidate.topicId) {
    return { topicId: candidate.topicId, created: false, reason: '已确认，复用现有选题' };
  }
  if (candidate.status === 'rejected' || candidate.status === 'merged') {
    return { topicId: null, created: false, reason: '候选已被拒绝或合并' };
  }

  const rawInput = [candidate.title, candidate.why].filter(Boolean).join('\n').slice(0, 20000);
  const topic = await createTopic(ownerId, {
    rawInput,
    title: candidate.title,
    sourceType: 'user_prompted',
    sourceRefs: candidate.sourceRefs,
  });
  // 结构化建议落到 Topic；confirmFields 只标作者确认的标题（点击保存即作者确认标题）。
  await updateTopic(ownerId, topic.id, {
    title: candidate.title,
    summary: candidate.why,
    ...(candidate.coreQuestion ? { coreQuestion: candidate.coreQuestion } : {}),
    coreAngle: candidate.angle || candidate.coreAngle,
    intendedAudience: candidate.audience,
    suggestedContentForms: candidate.suggestedForms,
    suggestedChannels: candidate.suggestedChannels,
    evidenceGaps: candidate.evidenceGaps,
    confirmFields: ['title'],
  });
  const marked = await markCandidateConfirmed(ownerId, candidateId, topic.id);
  // 竞争下另一个请求已先确认：删除本次多建的 Topic 会造成数据丢失风险，改为保留并返回已确认那个。
  if (!marked) {
    const latest = await getCandidate(ownerId, candidateId);
    return { topicId: latest?.topicId ?? topic.id, created: false, reason: '并发确认，复用先完成的选题' };
  }
  return { topicId: topic.id, created: true, reason: '' };
}

/** 作者拒绝候选（不建 Topic）。 */
export async function rejectTopicCandidate(ownerId: string, candidateId: string) {
  return markCandidateRejected(ownerId, candidateId);
}
