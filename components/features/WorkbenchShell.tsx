'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ChatWorkspace } from '@/components/features/ChatWorkspace';
import { WorkPanel } from '@/components/features/WorkPanel';
import { MobileViewTabs } from '@/components/features/MobileViewTabs';
import { DEFAULT_MOBILE_VIEW, type MobileView } from '@/lib/mobile-view';
import type { ViewChapter, ViewIdea, ViewMessage } from '@/components/features/workbench-view';

/**
 * 工作台三栏的客户端外壳（P1）。消息状态提到这里，让中间对话与右侧动态工作区联动：
 * 作者一说话、素材卡与草稿读数立刻在右栏反映，而不是等下一次服务端刷新。
 * 注意：素材卡的权威数据在数据库，这里只镜像本轮对话新增的卡；刷新后以服务端为准。
 */

type Props = {
  projectId: string;
  initialMessages: ViewMessage[];
  initialIdeas: ViewIdea[];
  chapters: ViewChapter[];
  /** UX-3：服务端从消息提取的未回答追问，只作展示，不落库。 */
  openQuestions?: string[];
  /** P16：从 Topic 进入时携带采访 scope，避免主题采访退化成项目级问答 */
  interviewScope?: { type: 'project' } | { type: 'topic'; id: string } | { type: 'writing_task'; id: string } | undefined;
  scopeLabel?: string | undefined;
  interviewActive?: boolean | undefined;
  lastQuestion?: string | undefined;
};

export function WorkbenchShell({
  projectId, initialMessages, initialIdeas, chapters, openQuestions = [],
  interviewScope, scopeLabel, interviewActive, lastQuestion,
}: Props) {
  const [messages, setMessages] = useState<ViewMessage[]>(initialMessages);
  const [ideas, setIdeas] = useState<ViewIdea[]>(initialIdeas);
  // UX-6：移动端三主视图（默认对话）。桌面由 CSS 保持三栏，状态只作用于移动端显隐。
  const [mobileView, setMobileView] = useState<MobileView>(DEFAULT_MOBILE_VIEW);

  // P7：观点卡的确认/排除/标类别走 Server Action 重定向，服务端会重算 initialIdeas。
  // 客户端 state 不跟着 props 变会让卡片停留在旧状态，这里按 props 同步权威数据。
  // 消息列表同理（草稿/审查读数来自它）：/api/chat 是先全量落库再逐条推 SSE，
  // 服务端重取的消息是超集，不会丢本地消息；父级是服务端组件，客户端 state 变更不会重渲染它。
  useEffect(() => {
    setIdeas(initialIdeas);
  }, [initialIdeas]);
  useEffect(() => {
    setMessages(initialMessages);
  }, [initialMessages]);

  // ChatWorkspace 内部维护消息列表；这里通过回调接收新增消息与素材的镜像更新。
  function onMessages(next: ViewMessage[]) {
    setMessages(next);
  }

  function onIdeas(added: ViewIdea[]) {
    setIdeas((prev) => {
      const seen = new Set(prev.map((i) => i.id));
      return [...added.filter((i) => !seen.has(i.id)), ...prev];
    });
  }

  return (
    <div className="workspace" data-mobile-view={mobileView}>
      <MobileViewTabs view={mobileView} onChange={setMobileView} ideasCount={ideas.length} />
      <aside
        className="workspace-side mobile-panel"
        id="mobile-panel-outline"
        data-view="outline"
        role="tabpanel"
        aria-labelledby="mobile-tab-outline"
        tabIndex={0}
      >
        <p className="eyebrow" style={{ marginBottom: 10 }}>创作空间</p>
        <nav className="rail" aria-label="工作台导航">
          <Link href={`/studio/${projectId}`} className="rail-item">
            <span className="rail-idx">00</span><span>概览</span>
          </Link>
          <Link href={`/studio/${projectId}/workbench`} className="rail-item" data-active>
            <span className="rail-idx">01</span><span>工作台</span>
          </Link>
          {chapters.map((chapter) => (
            <Link key={chapter.idx} href={`/studio/${projectId}/chapter/${chapter.id}`} className="rail-item">
              <span className="rail-idx">{String(chapter.idx).padStart(2, '0')}</span>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {chapter.title || '未命名'}
              </span>
            </Link>
          ))}
        </nav>
        <Link className="btn btn-quiet" href={`/studio/${projectId}/knowledge`} style={{ marginTop: 12, paddingLeft: 10 }}>
          知识库
        </Link>
        <Link className="btn btn-quiet" href={`/studio/${projectId}/rules`} style={{ marginTop: 6, paddingLeft: 10 }}>
          规则库
        </Link>
        <Link className="btn btn-quiet" href={`/studio/${projectId}/export`} style={{ marginTop: 6, paddingLeft: 10 }}>
          导出
        </Link>
        <Link className="btn btn-quiet" href={`/studio/${projectId}/growth`} style={{ marginTop: 6, paddingLeft: 10 }}>
          增长中心
        </Link>
        <Link className="btn btn-quiet" href={`/studio/${projectId}/dna`} style={{ marginTop: 6, paddingLeft: 10 }}>
          写作 DNA
        </Link>
        <Link className="btn btn-quiet" href={`/studio/${projectId}/outputs`} style={{ marginTop: 6, paddingLeft: 10 }}>
          内容作品
        </Link>
        <Link className="btn btn-quiet" href={`/studio/${projectId}/knowledge#style-preferences`} style={{ marginTop: 6, paddingLeft: 10 }}>
          表达偏好
        </Link>
        <p className="tiny muted" style={{ marginTop: 14, lineHeight: 1.7 }}>
          {chapters.length} 章 · 观点 {ideas.length} 条 · 消息 {messages.length} 条
        </p>
      </aside>

      <div
        className="mobile-panel"
        id="mobile-panel-chat"
        data-view="chat"
        role="tabpanel"
        aria-labelledby="mobile-tab-chat"
        tabIndex={0}
      >
        <ChatWorkspace
          projectId={projectId}
          initialMessages={initialMessages}
          onMessages={onMessages}
          onIdeas={onIdeas}
          interviewScope={interviewScope}
          scopeLabel={scopeLabel}
          interviewActive={interviewActive}
          lastQuestion={lastQuestion}
        />
      </div>

      <aside
        className="workspace-side mobile-panel"
        id="mobile-panel-ideas"
        data-view="ideas"
        role="tabpanel"
        aria-labelledby="mobile-tab-ideas"
        tabIndex={0}
      >
        <WorkPanel ideas={ideas} messages={messages} openQuestions={openQuestions} chapterCount={chapters.length} />
      </aside>
    </div>
  );
}
