import type { AgentRole, DriveLevel, SourceKind } from '@/lib/agent/types';

/** 传到浏览器的消息形状：日期序列化成字符串，其余与落库行一致。 */
export type ViewMessage = {
  id: string;
  role: 'user' | 'agent' | 'system';
  source: SourceKind | string;
  agentRole: AgentRole | string | null;
  content: string;
  trace: string[];
  createdAt: string;
};

export type ViewIdea = {
  id: string;
  tag: string;
  content: string;
  source: string;
  sourceRef: string;
  supports: string;
  counter: string;
  createdAt: string;
  /** P7：六类思想对象，旧卡为 null（不按 tag 猜类别，作者未标就显示未分类） */
  objectType: string | null;
  /** pending | confirmed | excluded */
  status: string;
  /** 确认关联到的消息 id 或观点卡 id */
  confirmedRef: string;
};

export type ViewChapter = {
  id: string;
  idx: number;
  title: string;
  claim: string;
  body: string;
  gap: string;
};

export type WorkbenchView = {
  projectId: string;
  title: string;
  level: DriveLevel;
  frameworkName: string;
  messages: ViewMessage[];
  ideas: ViewIdea[];
  chapters: ViewChapter[];
};
