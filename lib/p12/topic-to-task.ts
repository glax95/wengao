/**
 * P12.4 选题→写作任务：复用 P11 的 Profile/快照/正文，不建平行系统。
 * 只把作者确认过的字段带进任务；AI 建议不伪装为作者观点。
 */
import { isWritingPurpose } from '@/lib/p11/taxonomy';
import type { TopicRow } from '@/lib/db/schema';

export type TaskDraftFromTopic = {
  projectId: string;
  title: string;
  contentForm: string;
  primaryPurpose: string;
  secondaryPurpose?: string | undefined;
  channelFamily: string;
  targetDurationSeconds?: number | undefined;
  /** convert 目的必填：作者写清价值承诺与行动路径，不由系统编造。 */
  valuePromise?: string | undefined;
  callToAction?: string | undefined;
};

/** 来源快照：冻结确认状态，任务创建后 Topic 修改不自动改写。 */
export type TopicSourceSnapshot = {
  topicId: string;
  title: string;
  rawInput: string;
  confirmedFields: string[];
  summary: string;
  coreQuestion: string;
  coreAngle: string;
  intendedAudience: string;
  valueProposition: string;
  evidenceGaps: string[];
  sourceRefs: unknown[];
  /** 字段级确认态：只有出现在 ownerConfirmedFields 里的才算作者确认。 */
  fieldStatus: Record<string, 'owner-confirmed' | 'unconfirmed'>;
};

export function hasTopicConfirmed(topic: TopicRow, field: string): boolean {
  return topic.ownerConfirmedFields.includes(field);
}

/** 组装 Profile：未确认字段不写成作者事实；受众必须非空（P11 硬要求），用原文兜底并标注。 */
export function buildProfileFromTopic(topic: TopicRow, draft: TaskDraftFromTopic) {
  const audience = hasTopicConfirmed(topic, 'intendedAudience') && topic.intendedAudience.trim()
    ? topic.intendedAudience.trim()
    : '未指定读者（来自选题原文，尚未经作者确认）';
  const purpose = isWritingPurpose(draft.primaryPurpose) ? draft.primaryPurpose : 'share';
  const needsConversion = purpose === 'convert' || draft.secondaryPurpose === 'convert';
  if (needsConversion && (!draft.valuePromise?.trim() || !draft.callToAction?.trim())) {
    throw new Error('获客与转化目的必须写清价值承诺与行动路径（CTA），不能由系统代填');
  }
  return {
    contentForm: draft.contentForm,
    primaryPurpose: purpose,
    ...(draft.secondaryPurpose && isWritingPurpose(draft.secondaryPurpose)
      ? { secondaryPurpose: draft.secondaryPurpose } : {}),
    channelFamily: draft.channelFamily,
    audience: { description: audience.slice(0, 2000) },
    constraints: {
      ...(draft.targetDurationSeconds
        ? { targetDurationSeconds: Math.max(1, Math.min(86400, Math.floor(draft.targetDurationSeconds))) }
        : {}),
      ...(needsConversion
        ? { valuePromise: draft.valuePromise!.trim(), callToAction: draft.callToAction!.trim() }
        : {}),
    },
  };
}

/** 冻结来源快照：每个字段标注确认态，不把 AI 推断冒充作者确认。 */
export function buildTopicSourceSnapshot(topic: TopicRow): TopicSourceSnapshot {
  const fields = ['title', 'summary', 'coreQuestion', 'coreAngle', 'intendedAudience', 'valueProposition'];
  return {
    topicId: topic.id,
    title: topic.title,
    rawInput: topic.rawInput,
    confirmedFields: [...topic.ownerConfirmedFields],
    summary: topic.summary,
    coreQuestion: topic.coreQuestion,
    coreAngle: topic.coreAngle,
    intendedAudience: topic.intendedAudience,
    valueProposition: topic.valueProposition,
    evidenceGaps: topic.evidenceGaps,
    sourceRefs: topic.sourceRefs ?? [],
    fieldStatus: Object.fromEntries(
      fields.map((field) => [field, hasTopicConfirmed(topic, field) ? 'owner-confirmed' : 'unconfirmed']),
    ),
  };
}

/** 同步预览：只展示将要变化的字段，作者确认前不写任何数据。 */
export function previewTopicSync(topic: TopicRow, snapshot: TopicSourceSnapshot) {
  const fields = ['title', 'summary', 'coreQuestion', 'coreAngle', 'intendedAudience', 'valueProposition'] as const;
  return fields
    .map((field) => {
      const before = (snapshot as unknown as Record<string, unknown>)[field];
      const after = (topic as unknown as Record<string, unknown>)[field];
      return before === after ? null : {
        field,
        before: typeof before === 'string' ? before : '',
        after: typeof after === 'string' ? after : '',
        confirmed: hasTopicConfirmed(topic, field),
      };
    })
    .filter((v): v is NonNullable<typeof v> => v !== null);
}
