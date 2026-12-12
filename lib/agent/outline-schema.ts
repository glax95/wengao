import { z } from 'zod';

/**
 * P9.2 论证结构输出 Schema。
 *
 * 结构编辑不再只是「按类别分组」：每章必须说明承担的论证任务、指向来源思想对象，
 * 并保留反例/限制条件；没有来源的章节标记待补充，不伪装成作者观点。
 * 模型输出必须先过本 Schema 服务端校验才入库，校验失败降级到确定性分组。
 */

export const ArgumentRoleSchema = z.enum([
  'claim',        // 提出主张
  'reason',       // 给出理由
  'evidence',     // 摆出证据
  'case',         // 案例支撑
  'counter',      // 处理反例
  'boundary',     // 界定限制条件
  'conclusion',   // 收束结论
]);
export type ArgumentRole = z.infer<typeof ArgumentRoleSchema>;

export const ArgumentRelationSchema = z.enum([
  'cause',      // 因果
  'progress',   // 递进
  'parallel',   // 并列
  'contrast',   // 对比
  'depends',    // 依赖
  'conflict',   // 冲突
  'none',       // 首章或无明确关系
]);
export type ArgumentRelation = z.infer<typeof ArgumentRelationSchema>;

/** 一章的论证结构；sourceRefs 必须指向真实思想对象 id（服务端二次校验存在性）。 */
export const ArgumentChapterSchema = z.object({
  idx: z.number().int().min(1),
  title: z.string().trim().min(1).max(120),
  claim: z.string().trim().max(1000).default(''),
  gap: z.string().trim().max(1000).default(''),
  argumentRole: ArgumentRoleSchema.default('claim'),
  relationToPrev: ArgumentRelationSchema.default('none'),
  /** 来源思想对象 id；空数组表示待补充，服务端会标 gapNote */
  sourceRefs: z.array(z.string().min(1)).max(30).default([]),
  /** 本章承担的论证任务（一句话），供作者查看 */
  argumentTask: z.string().trim().max(300).default(''),
});
export type ArgumentChapter = z.infer<typeof ArgumentChapterSchema>;

export const ArgumentOutlineSchema = z.object({
  /** 全文主线：一句话说明论证如何推进 */
  mainline: z.string().trim().min(1).max(500),
  chapters: z.array(ArgumentChapterSchema).min(1).max(30),
  /** 论证链缺口：无法形成充分论证时明确指出，不擅自补造事实 */
  gaps: z.array(z.string().trim().max(300)).max(20).default([]),
});
export type ArgumentOutline = z.infer<typeof ArgumentOutlineSchema>;

/** 解析模型输出：容错剥离 ```json 包裹，再走严格 Schema。失败返回 null，调用方降级。 */
export function parseArgumentOutline(text: string): ArgumentOutline | null {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  const parsed = ArgumentOutlineSchema.safeParse(JSON.parse(cleaned.slice(start, end + 1)));
  return parsed.success ? parsed.data : null;
}
