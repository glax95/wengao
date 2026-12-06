import { z } from 'zod';

/** 所有外部输入在这里收口。Server Action 的第一行永远是 parse。 */

export const projectDraftSchema = z.object({
  title: z.string().trim().min(1, '给这本稿子起个名字').max(60, '书名太长了'),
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
