import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getBookForExport } from '@/lib/repo/writing';
import { ChapterEditor } from '@/components/features/ChapterEditor';
import { checkChapter } from '@/lib/standard/gates';
import { listEnabledRules } from '@/lib/repo/rules';
import { ensureProjectRevision } from '@/lib/repo/conversation';
import { findExperimentOpportunity } from '@/lib/agent/ablation';

type Props = { params: Promise<{ id: string; chapterId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id, chapterId } = await params;
  const ownerId = await requireOwnerId();
  const book = await getBookForExport(ownerId, id);
  const chapter = book?.chapters.find((c) => c.id === chapterId);
  return { title: chapter?.title ? `第 ${chapter.idx} 章 · ${chapter.title}` : '写作' };
}

export default async function ChapterPage({ params }: Props) {
  const { id, chapterId } = await params;
  const ownerId = await requireOwnerId();
  const book = await getBookForExport(ownerId, id);
  if (!book) notFound();

  const chapter = book.chapters.find((c) => c.id === chapterId);
  if (!chapter) notFound();

  const rules = await listEnabledRules(ownerId, id);
  // P5 条件提示：服务端确定性判定、L0 不打扰；失败不影响章节页渲染。
  let ablationOffer: { ruleId: string; reason: string } | undefined;
  try {
    const revision = await ensureProjectRevision(ownerId, id);
    if (revision.driveLevel !== 'L0') {
      const offer = findExperimentOpportunity(
        rules.map((r) => ({ ...r, enabled: true })),
        { idx: chapter.idx, title: chapter.title, claim: chapter.claim, body: chapter.body },
      );
      if (offer) ablationOffer = { ruleId: offer.rule.uuid ?? offer.rule.id, reason: offer.reason };
    }
  } catch {
    /* 提示是增强项，失败不影响编辑器 */
  }
  const siblings = book.chapters.map((item) => ({
    id: item.id,
    idx: item.idx,
    title: item.title,
    ready: checkChapter({
      claim: item.claim,
      body: item.body,
      isFirstChapter: item.idx === 1,
      frameworkName: book.project.frameworkName,
    }, rules).ready,
  }));

  return (
    <ChapterEditor
      projectId={book.project.id}
      coachProject={{
        id: book.project.id,
        title: book.project.title,
        premise: book.project.premise,
        reader: book.project.reader,
        promise: book.project.promise,
        modelType: book.project.modelType,
        frameworkName: book.project.frameworkName,
        frameworkParts: book.project.frameworkParts,
        boundary: book.project.boundary,
      }}
      chapter={{
        id: chapter.id,
        idx: chapter.idx,
        title: chapter.title,
        claim: chapter.claim,
        body: chapter.body,
        gap: chapter.gap,
      }}
      siblings={siblings}
      isFirstChapter={chapter.idx === 1}
      rules={rules}
      ablationOffer={ablationOffer}
    />
  );
}
