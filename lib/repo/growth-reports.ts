import 'server-only';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { growthReports, type GrowthReportRow } from '@/lib/db/schema';
import type { GrowthDimension } from '@/lib/p15/growth';

/**
 * P15.4 成长报告仓储（§27）：
 * - 来源分离，报告带 sourceKind，不把 AI 分析当系统统计或读者反馈；
 * - 维度可隐藏，隐藏只影响展示，不删除数据；
 * - 指纹缓存：同一批来源 + 配置版本复用，来源变化产新版本。
 */

const CONFIG_VERSION = 'p15.4-system-v1';

export async function getLatestGrowthReport(ownerId: string, from: string, to: string): Promise<GrowthReportRow | null> {
  const [row] = await db.select().from(growthReports)
    .where(and(eq(growthReports.ownerId, ownerId), eq(growthReports.periodFrom, from), eq(growthReports.periodTo, to)))
    .orderBy(desc(growthReports.createdAt))
    .limit(1);
  return row ?? null;
}

/**
 * 保存成长报告：同来源指纹 + 配置版本命中即复用，来源变化才新建；
 * sourceKind 必须如实标注，绝不把 AI 分析伪装成读者反馈或系统统计。
 */
export async function saveGrowthReport(input: {
  ownerId: string;
  periodFrom: string;
  periodTo: string;
  sourceKind: 'system' | 'ai' | 'owner_confirmed' | 'reader' | 'platform';
  dimensions: GrowthDimension[];
  sourceFingerprint: string;
}): Promise<{ report: GrowthReportRow; reused: boolean }> {
  const existing = await getLatestGrowthReport(input.ownerId, input.periodFrom, input.periodTo);
  if (existing && existing.sourceFingerprint === input.sourceFingerprint && existing.configVersion === CONFIG_VERSION) {
    return { report: existing, reused: true };
  }
  const [row] = await db.insert(growthReports).values({
    ownerId: input.ownerId,
    periodFrom: input.periodFrom,
    periodTo: input.periodTo,
    sourceKind: input.sourceKind,
    dimensions: input.dimensions as unknown as object[],
    sourceFingerprint: input.sourceFingerprint,
    configVersion: CONFIG_VERSION,
  }).returning();
  if (!row) throw new Error('成长报告写入失败');
  return { report: row, reused: false };
}

/** 隐藏/恢复维度：只改展示开关，不改报告内容与来源数据。 */
export async function setDimensionHidden(
  ownerId: string,
  reportId: string,
  key: string,
  hidden: boolean,
): Promise<GrowthReportRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(reportId) || !/^[a-z_]{1,40}$/.test(key)) return null;
  const [report] = await db.select().from(growthReports)
    .where(and(eq(growthReports.id, reportId), eq(growthReports.ownerId, ownerId)))
    .limit(1);
  if (!report) return null;
  const current = new Set(report.hiddenDimensions ?? []);
  if (hidden) current.add(key); else current.delete(key);
  const [updated] = await db.update(growthReports)
    .set({ hiddenDimensions: [...current] })
    .where(and(eq(growthReports.id, reportId), eq(growthReports.ownerId, ownerId)))
    .returning();
  return updated ?? null;
}

/** 返回报告并应用隐藏维度（隐藏的不下发明细）。 */
export function visibleDimensions(report: GrowthReportRow): GrowthDimension[] {
  const hidden = new Set(report.hiddenDimensions ?? []);
  return (report.dimensions as unknown as GrowthDimension[]).filter((d) => !hidden.has(d.key));
}
