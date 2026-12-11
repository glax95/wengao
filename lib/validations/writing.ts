import { z } from 'zod';

/** 所有外部输入在这里收口。Server Action 的第一行永远是 parse。 */

export const projectDraftSchema = z.object({
  title: z.string().trim().min(1, '给这本稿子起个名字').max(60, '书名太长了'),
  // UX-2 自然语言开场：作者的第一句话，原样入库、不摘要不改写。可选，兼容旧立项表单。
  opening: z.string().trim().max(2000, '开头说的太多了，先说一句就好').default(''),
  premise: z.string().trim().max(200).default(''),
  reader: z.string().trim().max(400).default(''),
  promise: z.string().trim().max(400).default(''),
  modelType: z.string().trim().max(40).default(''),
  frameworkName: z.string().trim().max(12).default(''),
  frameworkParts: z.array(z.string().trim().max(24)).max(5).default([]),
  boundary: z.string().trim().max(600).default(''),
});

export type ProjectDraftInput = z.infer<typeof projectDraftSchema>;

export const chapterPatchSchema = z.object({
  title: z.string().trim().max(60).optional(),
  claim: z.string().trim().max(300).optional(),
  body: z.string().max(30000).optional(),
  gap: z.string().trim().max(400).optional(),
});

export type ChapterPatchInput = z.infer<typeof chapterPatchSchema>;

export const interviewInputSchema = z.object({
  projectId: z.string().uuid(),
  chapterId: z.string().uuid().nullable().optional(),
  tag: z.string().trim().min(1).max(20),
  question: z.string().trim().min(1).max(400),
  answer: z.string().trim().min(1, '先写一句').max(4000),
});

export const addChapterSchema = z.object({
  projectId: z.string().uuid(),
  title: z.string().trim().max(60).default(''),
});

/** 自定义规则：作者写清要求与验法；工具不替作者生成判据。 */
export const customRuleSchema = z.object({
  name: z.string().trim().min(2, '给规则起个名字').max(40),
  rule: z.string().trim().min(10, '把要求写具体一点').max(600),
  check: z.string().trim().min(5, '写清怎么验').max(300),
  plain: z.string().trim().max(200).default(''),
  /** P5 来源四类受控前缀：自定义规则只能写 custom:，不允许前端伪装成通用或个人规则 */
  origin: z.string().trim().max(200).regex(/^custom:/, '自定义规则的来源须以 custom: 开头').default('custom:作者自定义'),
  stage: z.enum(['setup', 'interview', 'outline', 'draft', 'audit']).default('draft'),
  ask1: z.string().trim().max(200).default(''),
  ask2: z.string().trim().max(200).default(''),
});

/** P5 规则补充信息：受控长度与优先级范围，服务端收口后再落 ruleMeta。 */
export const ruleMetaSchema = z.object({
  ruleId: z.string().uuid('规则编号不合法'),
  articleType: z.string().trim().max(80).default(''),
  scene: z.string().trim().max(400).default(''),
  expected: z.string().trim().max(400).default(''),
  sideEffect: z.string().trim().max(400).default(''),
  priority: z.coerce.number().int().min(0).max(9).default(0),
});

export const ruleJudgmentSchema = z.object({
  evidence: z.string().trim().max(1200),
  pass: z.boolean(),
});
