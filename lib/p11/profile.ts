/**
 * P11.1 WritingTaskProfile 契约与不可变快照构造器。
 * 只做结构校验与确定性冻结，不解析规则、不解析工具、不调用模型（P11.2+ 才做）。
 */
import { z } from 'zod';
import {
  CHANNEL_FAMILY_IDS,
  CONTENT_FORM_IDS,
  PURPOSE_IDS,
  validateClassification,
  type ChannelFamily,
  type ContentForm,
  type WritingPurpose,
} from './taxonomy';

const trimmedText = (max: number) => z.string().trim().min(1).max(max);

export const audienceSchema = z.object({
  description: trimmedText(2000),
  knowledgeLevel: z.string().trim().max(80).optional(),
  needs: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
});

export const taskConstraintsSchema = z.object({
  targetLength: z
    .object({
      min: z.number().int().nonnegative().optional(),
      max: z.number().int().positive().optional(),
      unit: z.enum(['words', 'characters', 'pages']).optional(),
    })
    .optional(),
  targetDurationSeconds: z.number().int().positive().max(86400).optional(),
  desiredTone: z.string().trim().max(200).optional(),
  /** convert 目的必须写清价值承诺与行动路径（CTA）。 */
  valuePromise: z.string().trim().max(1000).optional(),
  callToAction: z.string().trim().max(1000).optional(),
  specialRequirements: z.array(z.string().trim().min(1).max(500)).max(30).optional(),
});

export const writingTaskProfileSchema = z
  .object({
    contentForm: z.enum(CONTENT_FORM_IDS),
    primaryPurpose: z.enum(PURPOSE_IDS),
    secondaryPurpose: z.enum(PURPOSE_IDS).optional(),
    channelFamily: z.enum(CHANNEL_FAMILY_IDS),
    channelProfileId: z.string().uuid().optional(),
    channelProfileVersion: z.string().trim().max(80).optional(),
    audience: audienceSchema,
    constraints: taskConstraintsSchema.default({}),
    workflowKey: z.string().trim().max(120).optional(),
    rubricKey: z.string().trim().max(120).optional(),
  })
  .superRefine((profile, ctx) => {
    const classification = validateClassification(profile);
    if (!classification.ok) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: classification.reason });
    }
    const needsConversion = profile.primaryPurpose === 'convert' || profile.secondaryPurpose === 'convert';
    if (needsConversion) {
      if (!profile.constraints.valuePromise) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['constraints', 'valuePromise'],
          message: 'convert 目的必须写清 valuePromise（价值承诺）',
        });
      }
      if (!profile.constraints.callToAction) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['constraints', 'callToAction'],
          message: 'convert 目的必须写清 callToAction（行动路径）',
        });
      }
    }
  });

export type WritingTaskProfile = z.infer<typeof writingTaskProfileSchema>;
export type Audience = z.infer<typeof audienceSchema>;
export type TaskConstraints = z.infer<typeof taskConstraintsSchema>;

export class ProfileValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProfileValidationError';
  }
}

/** 供 API/仓储共用的唯一入口：不把 Zod 错误对象直接透给前端。 */
export function parseWritingTaskProfile(raw: unknown): WritingTaskProfile {
  const parsed = writingTaskProfileSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    if (!first) throw new ProfileValidationError('Profile 校验失败');
    const path = first.path.join('.');
    throw new ProfileValidationError(path ? `${path}: ${first.message}` : first.message);
  }
  return parsed.data;
}

/** 生成最小合法 Profile，供旧长篇只读适配与测试使用。 */
export function defaultProfile(overrides: Partial<WritingTaskProfile> = {}): WritingTaskProfile {
  return parseWritingTaskProfile({
    contentForm: 'long_form',
    primaryPurpose: 'share',
    channelFamily: 'general',
    audience: { description: '普通读者' },
    constraints: {},
    ...overrides,
  });
}

export type SnapshotRule = {
  id: string;
  version: string;
  contentHash: string;
  strength: 'hard' | 'soft';
  reason?: string;
};
export type SnapshotTool = { id: string; version: string; reason?: string };

export type SnapshotDraft = {
  ownerId: string;
  outputId?: string | null;
  profile: WritingTaskProfile;
  rules?: SnapshotRule[];
  tools?: SnapshotTool[];
  workflowVersion?: string;
  outputSchemaVersion?: string;
  rubricVersion?: string;
  promptVersion?: string;
  modelName?: string;
  modelConfigVersion?: string;
  generationParams?: Record<string, unknown>;
};

export type ResolvedProfileSnapshotDraft = {
  ownerId: string;
  outputId: string | null;
  profileJson: WritingTaskProfile;
  rulesJson: SnapshotRule[];
  toolsJson: SnapshotTool[];
  workflowVersion: string;
  outputSchemaVersion: string;
  rubricVersion: string;
  promptVersion: string;
  modelName: string;
  modelConfigVersion: string;
  generationParams: Record<string, unknown>;
};

/**
 * 首版快照只冻结 Profile 与稳定的默认版本标记；rules/tools 为空数组，
 * 因为真实规则解析属于 P11.2。返回的是待 INSERT 的行，不落库、不 UPDATE。
 */
export function buildResolvedProfileSnapshot(input: SnapshotDraft): ResolvedProfileSnapshotDraft {
  return {
    ownerId: input.ownerId,
    outputId: input.outputId ?? null,
    profileJson: structuredClone(input.profile),
    rulesJson: input.rules ? structuredClone(input.rules) : [],
    toolsJson: input.tools ? structuredClone(input.tools) : [],
    workflowVersion: input.workflowVersion ?? input.profile.workflowKey ?? 'p11.1-default',
    outputSchemaVersion: input.outputSchemaVersion ?? `p11.1:${input.profile.contentForm}`,
    rubricVersion: input.rubricVersion ?? input.profile.rubricKey ?? 'unset',
    promptVersion: input.promptVersion ?? 'p11.1',
    modelName: input.modelName ?? '',
    modelConfigVersion: input.modelConfigVersion ?? '',
    generationParams: input.generationParams ? structuredClone(input.generationParams) : {},
  };
}

/** 给 UI 与导入校验用的窄类型，避免把整行数据库对象透传。 */
export type ProfileClassification = {
  contentForm: ContentForm;
  primaryPurpose: WritingPurpose;
  secondaryPurpose?: WritingPurpose;
  channelFamily: ChannelFamily;
};
