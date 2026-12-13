import 'server-only';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { projects, writingOutputs } from '@/lib/db/schema';
import { classifyHomeAudience, projectEntryHref, projectStatusLabel, type HomeAudience } from '@/lib/home/audience';
import { entryStats } from './daily-entries';
import { countTopicsByStatus } from './topics';

/**
 * 首页快照：一次聚合新/老用户判定与工作台所需的真实状态。
 * 全部查询都按 ownerId 隔离；只读、不写任何数据、不发起模型调用。
 *
 * 数据归属只依赖 ownerId。未来接入用户系统后，getOwnerId() 换成登录态解析即可，
 * 本层与展示层无需改动。
 */

const MAX_PROJECTS = 12;

export type ProjectHomeItem = {
  id: string;
  title: string;
  premise: string;
  statusLabel: string;
  updatedAt: string;
  activeOutputCount: number;
  latestOutputTitle: string | null;
  entryHref: string;
};

export type HomeSnapshot = {
  audience: HomeAudience;
  signals: {
    projectCount: number;
    writingOutputCount: number;
    dailyEntryCount: number;
    topicCount: number;
  };
  stats: {
    totalEntries: number;
    recordedDays: number;
    todayRecorded: boolean;
  };
  projects: ProjectHomeItem[];
};

/**
 * 取当前 owner 的首页快照。新 owner（middleware 刚签发）四类数据皆空 → 'new'。
 */
export async function getHomeSnapshot(ownerId: string): Promise<HomeSnapshot> {
  const [projectRows, outputRows, entries, topicCounts] = await Promise.all([
    db.select({
      id: projects.id,
      title: projects.title,
      premise: projects.premise,
      status: projects.status,
      updatedAt: projects.updatedAt,
    }).from(projects)
      .where(and(eq(projects.ownerId, ownerId), isNull(projects.archivedAt), isNull(projects.deletedAt)))
      .orderBy(desc(projects.updatedAt))
      .limit(MAX_PROJECTS),
    db.select({
      id: writingOutputs.id,
      projectId: writingOutputs.projectId,
      title: writingOutputs.title,
      workflowStatus: writingOutputs.workflowStatus,
      updatedAt: writingOutputs.updatedAt,
    }).from(writingOutputs)
      .where(and(eq(writingOutputs.ownerId, ownerId), isNull(writingOutputs.archivedAt)))
      .orderBy(desc(writingOutputs.updatedAt)),
    entryStats(ownerId),
    countTopicsByStatus(ownerId),
  ]);

  // 按项目聚合真实写作输出：进行中数量 + 最近一篇标题（不推断未发生的事）。
  const byProject = new Map<string, { count: number; latestTitle: string | null }>();
  for (const output of outputRows) {
    const slot = byProject.get(output.projectId) ?? { count: 0, latestTitle: null };
    if (slot.latestTitle === null) slot.latestTitle = output.title;
    slot.count += 1;
    byProject.set(output.projectId, slot);
  }

  const projectItems: ProjectHomeItem[] = projectRows.map((project) => {
    const aggregate = byProject.get(project.id) ?? { count: 0, latestTitle: null };
    return {
      id: project.id,
      title: project.title,
      premise: project.premise,
      statusLabel: projectStatusLabel(project.status),
      updatedAt: project.updatedAt.toISOString(),
      activeOutputCount: aggregate.count,
      latestOutputTitle: aggregate.latestTitle,
      entryHref: projectEntryHref(project.id, project.status),
    };
  });

  const topicCount = Object.values(topicCounts).reduce((sum, n) => sum + n, 0);
  const signals = {
    projectCount: projectRows.length,
    writingOutputCount: outputRows.length,
    dailyEntryCount: entries.totalEntries,
    topicCount,
  };

  return {
    audience: classifyHomeAudience(signals),
    signals,
    stats: {
      totalEntries: entries.totalEntries,
      recordedDays: entries.recordedDays,
      todayRecorded: entries.todayRecorded,
    },
    projects: projectItems,
  };
}
