/**
 * P11.3 四种内容形态的输出块结构化 Schema。
 * 纯函数：不读数据库、不调模型、不改角色编排。形态→块类型的合法性仍以 taxonomy.validateBlockType 为唯一入口；
 * 本模块只负责「该块 structured 字段是否符合所属形态的语义契约」。
 *
 * 兼容纪律：历史块 structured 为 {}（无结构化字段）视为旧格式，仍允许写入/读取；
 * 一旦带字段就必须符合对应块类型 Schema，否则拒绝落库并给可读错误。
 */
import { z } from 'zod';
import { blockTypesFor, type ContentForm } from './taxonomy';

/** P11.3 输出结构版本；写进块快照由调用方冻结，不在本模块读配置。 */
export const OUTPUT_FORMS_SCHEMA_VERSION = 'p11.3-forms-v1';

const txt = (max = 2000) => z.string().trim().min(1).max(max);
const optTxt = (max = 2000) => z.string().trim().max(max).optional();
const seconds = z.number().int().nonnegative().max(86400);

/** 长篇文本：章节 / 论点 / 论据 / 过渡。 */
export const longFormSchemas = {
  section: z.object({ heading: optTxt(300), level: z.number().int().min(1).max(6).optional(), summary: optTxt(), keyPoints: z.array(txt(500)).max(30).optional() }),
  claim: z.object({ statement: txt(), support: z.array(txt(500)).max(30).optional(), status: z.enum(['author', 'ai', 'pending']).optional() }),
  evidence: z.object({ kind: z.enum(['data', 'case', 'quote', 'logic', 'experience']).optional(), detail: txt(), sourceId: optTxt(200) }),
  transition: z.object({ relation: z.enum(['cause', 'contrast', 'sequence', 'elaborate']).optional(), from: optTxt(500), to: optTxt(500) }),
};

/** 口播与视听脚本：节拍 / 口播 / 画面 / 字幕 / CTA；seconds 为相对起始秒，durationSeconds 为时长预算。 */
export const spokenScriptSchemas = {
  beat: z.object({ name: txt(200), startSeconds: seconds.optional(), durationSeconds: seconds.optional(), goal: optTxt(500) }),
  spoken: z.object({ text: txt(20000), startSeconds: seconds.optional(), durationSeconds: seconds.optional() }),
  visual: z.object({ description: txt(2000), shotType: optTxt(80), startSeconds: seconds.optional() }),
  caption: z.object({ text: txt(1000), startSeconds: seconds.optional(), endSeconds: seconds.optional() }),
  cta: z.object({ action: txt(1000), startSeconds: seconds.optional(), leadSeconds: seconds.optional() }),
};

/** 课程与教学：目标 / 模块 / 课时 / 活动 / 测评；测评必须对齐至少一个目标。 */
export const courseSchemas = {
  objective: z.object({ goal: txt(1000), objectiveId: optTxt(80), measurable: z.boolean().optional(), assessmentRef: optTxt(80) }),
  module: z.object({ name: txt(300), order: z.number().int().positive().optional(), objectiveRefs: z.array(txt(80)).max(20).optional() }),
  lesson: z.object({ name: txt(300), moduleRef: optTxt(80), minutes: z.number().int().positive().max(1440).optional(), objectiveRefs: z.array(txt(80)).max(20).optional() }),
  activity: z.object({ name: txt(500), lessonRef: optTxt(80), type: z.enum(['discussion', 'exercise', 'reading', 'quiz', 'project']).optional() }),
  assessment: z.object({ name: txt(500), objectiveRef: txt(80), criteria: z.array(txt(500)).max(20).optional() }),
};

/** 研究与专业论证：问题 / 方法 / 证据 / 论点 / 引用 / 局限；证据与引用必须有来源定位。 */
export const researchSchemas = {
  question: z.object({ question: txt(1000), scope: optTxt(500) }),
  method: z.object({ name: txt(500), steps: z.array(txt(1000)).max(30).optional() }),
  evidence: z.object({ kind: z.enum(['data', 'case', 'document', 'observation']).optional(), detail: txt(), sourceLocator: txt(500) }),
  claim: z.object({ statement: txt(), evidenceRefs: z.array(txt(80)).max(30).optional() }),
  citation: z.object({ source: txt(1000), locator: txt(500), claimRef: optTxt(80) }),
  limitation: z.object({ description: txt(), impact: optTxt(1000) }),
};

type SchemaMap = Record<string, z.ZodTypeAny>;
const SCHEMAS: Record<ContentForm, SchemaMap> = {
  long_form: longFormSchemas,
  spoken_script: spokenScriptSchemas,
  course: courseSchemas,
  research_document: researchSchemas,
};

/** 最小块形状：仓储/检查器传入的是行对象，本模块只认这两个字段。 */
export type StructuredBlock = { blockType: string; structured: Record<string, unknown> };

export type StructuredValidation = { ok: true } | { ok: false; reason: string };

function fullSchema(contentForm: ContentForm, blockType: string): z.ZodTypeAny | undefined {
  return blockTypesFor(contentForm).includes(blockType) ? SCHEMAS[contentForm][blockType] : undefined;
}

/**
 * 按形态与块类型校验 structured。
 * {} 视为旧格式放行；带字段则必须过对应 Schema，失败返回可读 reason，绝不静默改字段。
 */
export function validateStructured(
  contentForm: string,
  blockType: string,
  structured: Record<string, unknown> | undefined,
): StructuredValidation {
  const allowed = blockTypesFor(contentForm as ContentForm);
  if (allowed.length === 0) return { ok: false, reason: `未知内容形态 ${contentForm}` };
  if (!allowed.includes(blockType)) {
    return { ok: false, reason: `blockType ${blockType} 不属于 ${contentForm} 的块类型（允许：${allowed.join('、')}）` };
  }
  if (!structured || Object.keys(structured).length === 0) return { ok: true };
  const schema = fullSchema(contentForm as ContentForm, blockType);
  if (!schema) return { ok: true };
  const parsed = schema.safeParse(structured);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const path = first?.path.join('.') ?? '';
    return { ok: false, reason: `${contentForm}.${blockType} structured ${path ? `字段 ${path} ` : ''}${first?.message ?? '校验失败'}` };
  }
  return { ok: true };
}

/** 取该形态的块类型列表（与 taxonomy 同源），供 UI/prompt 复用，不另立清单。 */
export function formBlockTypes(contentForm: string): readonly string[] {
  return blockTypesFor(contentForm as ContentForm);
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 口播时长预算：累计所有带 durationSeconds 的块，不超过 targetSeconds。
 * 没写预算或块没写时长都不报错（不替作者推断），超出才返回可读 reason。
 */
export function validateSpokenBudget(
  blocks: StructuredBlock[],
  targetSeconds?: number,
): StructuredValidation {
  if (targetSeconds === undefined) return { ok: true };
  const total = blocks.reduce((sum, b) => sum + asNumber(b.structured?.durationSeconds), 0);
  if (total > targetSeconds) {
    return { ok: false, reason: `口播累计时长 ${total}s 超过预算 ${targetSeconds}s` };
  }
  return { ok: true };
}

/**
 * 课程目标-教学-评价对齐：测评的 objectiveRef 必须指向已声明的目标 id；
 * 未声明任何目标 id 时只要求 block 自身字段合法，不凭空判断对齐。
 */
export function validateCourseAlignment(blocks: StructuredBlock[]): StructuredValidation {
  const objectives = blocks
    .filter((b) => b.blockType === 'objective')
    .map((b) => asString(b.structured?.objectiveId))
    .filter(Boolean);
  const assessments = blocks.filter((b) => b.blockType === 'assessment' && Object.keys(b.structured ?? {}).length > 0);
  if (objectives.length === 0) return { ok: true };
  for (const assessment of assessments) {
    const ref = asString(assessment.structured?.objectiveRef);
    if (!ref || !objectives.includes(ref)) {
      return { ok: false, reason: `测评 ${assessment.structured?.name ?? ''} 的 objectiveRef 未对齐任何已声明目标` };
    }
  }
  return { ok: true };
}

/** 研究引用定位：每条带字段的 citation/evidence 必须有非空来源定位，且 evidenceRefs 指向已声明证据。 */
export function validateResearchCitations(blocks: StructuredBlock[]): StructuredValidation {
  const evidenceIds = new Set(
    blocks.filter((b) => b.blockType === 'evidence').map((b) => asString(b.structured?.sourceLocator)).filter(Boolean),
  );
  for (const block of blocks) {
    if (Object.keys(block.structured ?? {}).length === 0) continue;
    if (block.blockType === 'citation' && !asString(block.structured?.locator)) {
      return { ok: false, reason: '引用必须有来源定位 locator（页码/URL/条号）' };
    }
    if (block.blockType === 'evidence' && !asString(block.structured?.sourceLocator)) {
      return { ok: false, reason: '证据必须有来源定位 sourceLocator' };
    }
    if (block.blockType === 'claim') {
      const refs = Array.isArray(block.structured?.evidenceRefs) ? block.structured.evidenceRefs : [];
      if (evidenceIds.size > 0 && refs.some((r) => !evidenceIds.has(asString(r)))) {
        return { ok: false, reason: '论点引用了未声明的证据定位' };
      }
    }
  }
  return { ok: true };
}

/** 形态级整体校验：逐块 Schema + 口播预算/课程对齐/研究定位，一处失败即返回原因。 */
export function validateFormBlocks(
  contentForm: string,
  blocks: StructuredBlock[],
  targetSeconds?: number,
): StructuredValidation {
  for (const block of blocks) {
    const result = validateStructured(contentForm, block.blockType, block.structured);
    if (!result.ok) return result;
  }
  if (contentForm === 'spoken_script') return validateSpokenBudget(blocks, targetSeconds);
  if (contentForm === 'course') return validateCourseAlignment(blocks);
  if (contentForm === 'research_document') return validateResearchCitations(blocks);
  return { ok: true };
}
