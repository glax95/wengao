import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getBookForExport } from '@/lib/repo/writing';
import { ChapterEditor } from '@/components/features/ChapterEditor';
import { checkChapter } from '@/lib/standard/gates';
import { listEnabledRules } from '@/lib/repo/rules';
import { ensureProjectRevision, listMessages } from '@/lib/repo/conversation';
import { listAdoptedIdsForMessages } from '@/lib/repo/drafts';
import type { ViewMessage } from '@/components/features/workbench-view';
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
  // UX-4/UX-7.3 草稿建议：写作编辑产出且带非空 trace。
  // 章节归属只认 message.target_chapter_id：匹配当前章才是本章草稿；
  // NULL 是历史「未分配」草稿，单独列出、必须作者显式指派，绝不按角色或时间猜。
  // 失败降级为空数组，不影响编辑器；trace 原样传给前端展示来源，不伪造。
  let drafts: ViewMessage[] = [];
  let unassignedDrafts: ViewMessage[] = [];
  let adoptedIds: string[] = [];
  try {
    const msgs = await listMessages(ownerId, id);
    const allDrafts = msgs.filter((m) => m.agentRole === 'writing-editor' && m.trace.length > 0);
    const toView = (m: (typeof allDrafts)[number]): ViewMessage => ({
      id: m.id,
      role: m.role as ViewMessage['role'],
      source: m.source,
      agentRole: m.agentRole,
      content: m.content,
      trace: m.trace,
      createdAt: m.createdAt.toISOString(),
    });
    drafts = allDrafts.filter((m) => m.targetChapterId === chapterId).map(toView);
    unassignedDrafts = allDrafts.filter(
      (m) => m.targetChapterId === null || m.targetChapterId === undefined,
    ).map(toView);
    adoptedIds = await listAdoptedIdsForMessages(
      ownerId, id, chapterId, [...drafts, ...unassignedDrafts].map((d) => d.id),
    );
  } catch {
    /* 草稿是增强项，读取失败不影响编辑器 */
  }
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
      drafts={drafts}
      unassignedDrafts={unassignedDrafts}
      adoptedIds={adoptedIds}
    />
  );
}
