/**
 * P11.1 旧长篇只读适配层：把现有 chapters 映射为默认 long_form 视图。
 * 严禁写库、严禁新增 writing_outputs / output_blocks 行、严禁回填历史正文。
 */
import type { ChapterRow } from '@/lib/db/schema';
import { defaultProfile, type WritingTaskProfile } from './profile';

export const LEGACY_CONTENT_FORM = 'long_form' as const;
export const LEGACY_PROFILE: WritingTaskProfile = defaultProfile({
  contentForm: LEGACY_CONTENT_FORM,
  primaryPurpose: 'share',
  channelFamily: 'general',
});

export type LegacyBlockView = {
  ordinal: number;
  blockType: 'section';
  title: string;
  content: string;
  plainText: string;
  contentVersion: number;
};

export type LegacyOutputView = {
  source: 'legacy-chapters';
  projectId: string;
  title: string;
  contentForm: typeof LEGACY_CONTENT_FORM;
  profile: WritingTaskProfile;
  blocks: LegacyBlockView[];
};

/** 去掉 Markdown 标记生成只读检索文本，不改写历史正文。 */
export function plainTextFromLegacy(body: string): string {
  return body
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/[*_`>]/g, '')
    .trim();
}

/**
 * 只把调用方传入的旧章节行转成视图；排序沿用章节 idx，不修改任何行。
 * 历史 chapters 的读写仍走原仓储，这里不提供任何 write API。
 */
export function mapLegacyChaptersToOutput(input: {
  projectId: string;
  title: string;
  chapters: ReadonlyArray<Pick<ChapterRow, 'idx' | 'title' | 'claim' | 'body' | 'contentVersion'>>;
}): LegacyOutputView {
  const chapters = [...input.chapters].sort((a, b) => a.idx - b.idx);
  return {
    source: 'legacy-chapters',
    projectId: input.projectId,
    title: input.title,
    contentForm: LEGACY_CONTENT_FORM,
    profile: structuredClone(LEGACY_PROFILE),
    blocks: chapters.map((chapter, index) => ({
      ordinal: chapter.idx > 0 ? chapter.idx : index + 1,
      blockType: 'section',
      title: chapter.title,
      content: chapter.body,
      plainText: plainTextFromLegacy(chapter.body),
      contentVersion: chapter.contentVersion,
    })),
  };
}
