import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { getTopic, TopicAccessError, updateTopic } from '@/lib/repo/topics';
import { resolveTopicRules, saveTopicAnalysis, TopicAnalysisError } from '@/lib/repo/topic-analysis';
import { chooseProposal } from '@/lib/p12/topic-coach';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * P12.2 选题打磨：确定性分析（规则 + 已填字段），当前不接模型、不编造。
 * modelProposal 固定为 null，因此 source 恒为 deterministic；保留 source 分支
 * 只为将来接模型时复用同一校验闸门。作者显式 applyToTopic 才写回，且只写
 * 作者已确认的字段，建议只作运行记录，绝不冒充 AI 输出。
 */
export async function POST(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  const raw: unknown = await request.json().catch(() => null);
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  try {
    const topic = await getTopic(ownerId, id);
    if (!topic) return NextResponse.json({ error: '找不到这条选题' }, { status: 404 });

    const rules = await resolveTopicRules(ownerId, 'topic_development');
    const { proposal, source } = chooseProposal({
      rawInput: topic.rawInput,
      title: topic.title,
      coreQuestion: topic.coreQuestion,
      coreAngle: topic.coreAngle,
      intendedAudience: topic.intendedAudience,
      evidenceGaps: topic.evidenceGaps,
      rules,
      modelProposal: null,
    });
    const saved = await saveTopicAnalysis({
      ownerId,
      topicId: id,
      stage: 'topic_development',
      proposal,
      rules,
      promptVersion: source === 'model' ? 'p12.2-model-v1' : 'p12.2-deterministic-v1',
      modelName: source === 'model' ? 'pending' : '',
      requireCoreQuestion: source === 'model',
    });

    // 作者显式确认字段后才写回选题卡；AI/确定性建议只作为运行记录，不改作者原文。
    const confirmed = body.applyToTopic === true;
    if (confirmed) {
      await updateTopic(ownerId, id, {
        title: proposal.proposedTitle,
        coreQuestion: proposal.coreQuestion,
        coreAngle: proposal.coreAngle,
        intendedAudience: proposal.intendedAudience,
        valueProposition: proposal.valueProposition,
        confirmFields: ['title', 'coreQuestion', 'coreAngle', 'intendedAudience', 'valueProposition'],
      });
    }

    return NextResponse.json({
      proposal: saved.proposal,
      source,
      appliedRules: rules,
      analysisId: saved.id,
      note: source === 'deterministic'
        ? '这是按规则与已填字段做的确定性整理，不是模型生成；没有新增任何来源事实。'
        : '模型提案已按规则校验；请作者逐项确认后再写入选题卡。',
    });
  } catch (error) {
    if (error instanceof TopicAccessError) return NextResponse.json({ error: error.message }, { status: 404 });
    if (error instanceof TopicAnalysisError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
