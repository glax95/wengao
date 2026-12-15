import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireOwnerId } from '@/lib/auth/session';
import { getProject, getBookForExport } from '@/lib/repo/writing';
import { ensureProjectRevision, listMessages, listIdeaCards } from '@/lib/repo/conversation';
import { getFirstRun } from '@/lib/repo/first-run';
import { retryFirstResponseAction } from '@/app/studio/actions';
import { DRIVE_LEVELS, type DriveLevel } from '@/lib/agent/types';
import { projectGaps } from '@/lib/coach/engine';
import { extractSignals, extractOpenQuestions } from '@/lib/agent/writing-context';
import { getActiveInterview, validateInterviewScope } from '@/lib/repo/interview-sessions';
import { getTopic } from '@/lib/repo/topics';
import { DriveControl } from '@/components/features/DriveControl';
import { FirstRunStarter } from '@/components/features/FirstRunStarter';
import { WorkbenchShell } from '@/components/features/WorkbenchShell';
import type {
  ViewMessage,
  ViewIdea,
  ViewChapter,
} from '@/components/features/workbench-view';

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ scopeType?: string; scopeId?: string }>;
};

export const metadata: Metadata = { title: '工作台' };

export default async function WorkbenchPage({ params, searchParams }: Props) {
  const { id } = await params;
  const query = await searchParams;
  const ownerId = await requireOwnerId();
  const project = await getProject(ownerId, id);
  if (!project) notFound();

  // P16：从 Topic 详情进入时用 scope 打开主题采访，不让对话退回泛化项目问答。
  const uuid = /^[0-9a-f-]{36}$/i;
  const scope = query.scopeType === 'topic' && query.scopeId && uuid.test(query.scopeId)
    ? { type: 'topic' as const, id: query.scopeId }
    : query.scopeType === 'writing_task' && query.scopeId && uuid.test(query.scopeId)
      ? { type: 'writing_task' as const, id: query.scopeId }
      : { type: 'project' as const };
  let scopeLabel = '';
  let interviewActive = false;
  let lastQuestion = '';
  try {
    await validateInterviewScope(ownerId, id, scope);
    const active = await getActiveInterview(ownerId, id, scope);
    interviewActive = Boolean(active);
    const current = active?.questions.find((q) => q.id === active.session.currentQuestionId);
    lastQuestion = current?.text ?? '';
    if (scope.type === 'topic') {
      const topic = await getTopic(ownerId, scope.id);
      scopeLabel = `主题采访：${topic?.title || '选题'}`;
    } else if (scope.type === 'writing_task') {
      scopeLabel = '写作任务采访';
    }
  } catch {
    notFound();
  }

  const gaps = projectGaps(project);
  const revision = await ensureProjectRevision(ownerId, id);
  const level: DriveLevel = DRIVE_LEVELS.includes(revision.driveLevel as DriveLevel)
    ? (revision.driveLevel as DriveLevel)
    : 'L3';

  // Q5：旧数据读取时映射、不物理回填。章节直接读旧表，新表只存对话与新增素材。
  const book = await getBookForExport(ownerId, id);
  const [rawMessages, rawIdeas, firstRun] = await Promise.all([
    listMessages(ownerId, id),
    listIdeaCards(ownerId, id),
    getFirstRun(ownerId, id),
  ]);

  // UX-3 待解决区：复用 P7 的纯函数从消息提取未回答追问（不落库、不调 LLM）。
  // 排除被作者排除的确认卡关联目标，避免从消息历史复活（P7 深审锁死的纪律）。
  const excludedTargets = new Set(
    rawIdeas.filter((c) => c.status === 'excluded' && c.confirmedRef).map((c) => c.confirmedRef as string),
  );
  const { answeredAgentIds } = extractSignals(rawMessages, excludedTargets);
  const openQuestions = extractOpenQuestions(rawMessages, answeredAgentIds).map((q) => q.value);

  const messages: ViewMessage[] = rawMessages.map((m) => ({
    id: m.id,
    role: m.role as ViewMessage['role'],
    source: m.source,
    agentRole: m.agentRole,
    content: m.content,
    trace: m.trace,
    createdAt: m.createdAt.toISOString(),
  }));
  const ideas: ViewIdea[] = rawIdeas.map((c) => ({
    id: c.id,
    tag: c.tag,
    content: c.content,
    source: c.source,
    sourceRef: c.sourceRef,
    supports: c.supports,
    counter: c.counter,
    createdAt: c.createdAt.toISOString(),
    // 旧卡新增列为 NULL/默认，不改原话、不回填，只按读取值映射给前端。
    objectType: c.objectType ?? null,
    status: c.status ?? 'pending',
    confirmedRef: c.confirmedRef ?? '',
  }));
  const chapters: ViewChapter[] = (book?.chapters ?? []).map((c) => ({
    id: c.id,
    idx: c.idx,
    title: c.title,
    claim: c.claim,
    body: c.body,
    gap: c.gap,
  }));

  // UX-7.1：服务端读首轮状态，pending/processing 显示真实进度，failed 显示原因和重试入口。
  // 触发由幂等路由完成；这里只读状态，不替作者伪造主编回应。
  const firstRunning = firstRun?.status === 'pending' || firstRun?.status === 'processing';
  const currentTask = firstRunning
    ? '主编正在阅读你的想法…'
    : messages.length === 0
      ? '先把你想写的东西说出来，主编会接着问你'
      : chapters.length === 0
        ? `已聊 ${messages.length} 条。想法够了就去「结构」搭框架`
        : `已有 ${chapters.length} 章，可以继续写作或先审校`;

  // UX-7.1：老项目（无 first-run 行）只有首句、没有任何助手消息时，不自动补造首轮，
  // 只提示可在对话区直接接着说（首轮幂等流程没有状态行可抢占，不能当常规重试入口用）。
  const legacyCanResume = !firstRun
    && messages.length === 1
    && messages[0]?.role === 'user';

  return (
    <section style={{ marginTop: 18, display: 'grid', gap: 14 }}>
      <FirstRunStarter projectId={id} status={firstRun?.status ?? 'none'} />
      {/* UX-7.4：标题由布局统一展示一次，这里只留一行下一步提示，不再堆叠第二套大标题。 */}
      <p className="small muted" role="status" style={{ margin: 0 }}>{currentTask}</p>

      {firstRun?.status === 'failed' && (
        <div className="small muted" role="status" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ flex: 1, minWidth: 240 }}>
            主编首轮没接上：{firstRun.error || '未知原因'}。你的首句已原样保留。
          </span>
          <form action={retryFirstResponseAction.bind(null, id)}>
            <button type="submit" className="btn btn-quiet">重试主编首轮</button>
          </form>
        </div>
      )}

      {legacyCanResume && (
        <p className="small muted" role="status">
          这是之前留下的稿子。下面直接接着说，主编会正常接话。
        </p>
      )}

      {gaps.length > 0 && (
        /* UX-7.4：完善提醒默认折叠，不挤占对话区；需要时展开，附去补齐入口。 */
        <details className="small muted">
          <summary style={{ cursor: 'pointer' }}>立项资料还缺 {gaps.length} 项，展开看看</summary>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
            <span style={{ flex: 1, minWidth: 240 }}>
              {gaps.join('；')}。不急着现在填，不影响先聊想法。
            </span>
            <Link href={`/studio/${id}/setup`} className="btn btn-quiet">
              去补齐 →
            </Link>
          </div>
        </details>
      )}

      <DriveControl projectId={id} level={level} />

      <WorkbenchShell
        projectId={id}
        initialMessages={messages}
        initialIdeas={ideas}
        chapters={chapters}
        openQuestions={openQuestions}
        interviewScope={scope}
        scopeLabel={scopeLabel}
        interviewActive={interviewActive}
        lastQuestion={lastQuestion}
      />
    </section>
  );
}
