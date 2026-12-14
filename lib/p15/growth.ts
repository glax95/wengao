import 'server-only';
import { and, eq, gte, isNull, lte } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { dailyEntries, topics, writingOutputs } from '@/lib/db/schema';
import { entryTextHashOf, sourceFingerprintOf } from '@/lib/p13/idempotency';
import { forbiddenPhraseIn } from './insight-types';

/**
 * P15.4 个性化成长反馈（§27）：
 * - 可观察维度，基于真实记录/选题/作品，不给总分、不推断人格/心理/智力；
 * - 前后用具体例子与日期对比，评价标准一致；
 * - 不因记录数量多就判成长更好；
 * - 评价来源分离：系统统计 / AI 文本分析 / 作者确认 / 读者反馈 / 平台数据。
 */

export type GrowthDimension = {
  key: string;
  label: string;
  sourceKind: 'system' | 'ai' | 'owner_confirmed' | 'reader' | 'platform';
  before: { period: string; detail: string; examples: string[] };
  after: { period: string; detail: string; examples: string[] };
  /** 计算/判断方式，作者可查看 */
  method: string;
  /** 仍需探索的部分，与进步并列呈现 */
  openPart: string;
};

type GrowthDimensionKey =
  'recurring_themes' | 'theme_range' | 'expression_specificity' | 'evidence_usage' |
  'counter_boundary' | 'record_to_work' | 'author_feedback';
export const GROWTH_DIMENSION_LABEL: Record<GrowthDimensionKey, string> = {
  recurring_themes: '长期关注的主题',
  theme_range: '主题范围变化',
  expression_specificity: '表达的具体程度',
  evidence_usage: '论据与案例使用',
  counter_boundary: '反方与边界意识',
  record_to_work: '从记录到作品的路径',
  author_feedback: '对 AI 洞察的反馈',
};

type PeriodData = {
  entries: Array<{ text: string; date: string; type: string }>;
  topicTitles: string[];
  outputTitles: string[];
  fingerprint: string;
};

/** 加载一个时间段的真实数据（系统统计来源），软删除排除。 */
async function loadPeriod(ownerId: string, from: string, to: string): Promise<PeriodData> {
  const dateStr = (d: unknown) => typeof d === 'string' ? d.slice(0, 10) : String(d).slice(0, 10);
  const [entryRows, topicRows, outputRows] = await Promise.all([
    db.select({ text: dailyEntries.currentText, date: dailyEntries.localDate, type: dailyEntries.entryType })
      .from(dailyEntries)
      .where(and(eq(dailyEntries.ownerId, ownerId), isNull(dailyEntries.deletedAt),
        gte(dailyEntries.localDate, from), lte(dailyEntries.localDate, to)))
      .orderBy(dailyEntries.localDate)
      .limit(200),
    db.select({ title: topics.title })
      .from(topics)
      .where(and(eq(topics.ownerId, ownerId), isNull(topics.archivedAt)))
      .limit(200),
    db.select({ title: writingOutputs.title })
      .from(writingOutputs)
      .where(eq(writingOutputs.ownerId, ownerId))
      .limit(200),
  ]);
  const entries = entryRows.filter((r) => {
    const d = dateStr(r.date);
    return d >= from && d <= to;
  }).map((r) => ({ text: r.text ?? '', date: dateStr(r.date), type: r.type }));
  const fingerprint = sourceFingerprintOf(
    entries.map((e) => ({ id: e.date, textHash: entryTextHashOf(e.text) })),
  );
  return {
    entries,
    topicTitles: topicRows.map((r) => r.title).filter(Boolean),
    outputTitles: outputRows.map((r) => r.title).filter(Boolean),
    fingerprint,
  };
}

function clip(text: string, max = 40): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function detectConcrete(text: string): number {
  return (text.match(/\d|比如|例如|某次|当时|具体|因为|结果/g) ?? []).length;
}

/** 计算可观察维度：只列前后都有真实数据的维度，数据不足明确标注，不硬下成长结论。 */
export function computeGrowthDimensions(before: PeriodData, after: PeriodData, beforeLabel: string, afterLabel: string): GrowthDimension[] {
  const dims: GrowthDimension[] = [];
  const sources = (d: PeriodData) => d.entries.map((e) => clip(e.text, 50));

  // 长期主题：两期都出现的具体词，附真实例子。
  if (before.entries.length > 0 && after.entries.length > 0) {
    const beforeText = before.entries.map((e) => e.text).join(' ');
    const afterText = after.entries.map((e) => e.text).join(' ');
    const shared = ['协作', '流程', '写作', '选题', '读者', '证据', '产品', '团队']
      .filter((w) => beforeText.includes(w) && afterText.includes(w));
    dims.push({
      key: 'recurring_themes',
      label: GROWTH_DIMENSION_LABEL.recurring_themes,
      sourceKind: 'system',
      before: { period: beforeLabel, detail: shared.length > 0 ? `两期都出现「${shared.join('、')}」` : '两期主题不同', examples: sources(before).slice(0, 2) },
      after: { period: afterLabel, detail: shared.length > 0 ? `本期仍出现「${shared.join('、')}」` : '本期出现新主题', examples: sources(after).slice(0, 2) },
      method: '在两期真实记录原文中检索固定主题词，比较是否同时出现；不代表重要性排序。',
      openPart: shared.length === 0 ? '主题变化是否是有意的转向，需要你自己判断。' : '这些主题是否仍重要，由你判断。',
    });

    // 表达具体度：使用具体数字/案例标记的比例，附例子。
    const bConcrete = before.entries.filter((e) => detectConcrete(e.text) > 0);
    const aConcrete = after.entries.filter((e) => detectConcrete(e.text) > 0);
    dims.push({
      key: 'expression_specificity',
      label: GROWTH_DIMENSION_LABEL.expression_specificity,
      sourceKind: 'system',
      before: { period: beforeLabel, detail: `${bConcrete.length}/${before.entries.length} 条记录含数字、案例或因果词`, examples: bConcrete.slice(0, 2).map((e) => clip(e.text, 50)) },
      after: { period: afterLabel, detail: `${aConcrete.length}/${after.entries.length} 条记录含数字、案例或因果词`, examples: aConcrete.slice(0, 2).map((e) => clip(e.text, 50)) },
      method: '统计原文中是否出现数字、「比如/例如/因为/结果」等具体表达标记；只描述表达形式，不评价能力。',
      openPart: '具体表达是否更贴合你的目标读者，需要结合作品判断。',
    });

    // 论据与边界意识：出现「比如/证据」与「但是/边界/例外」分别计数。
    const countWords = (list: Array<{ text: string }>, words: RegExp) => list.filter((e) => words.test(e.text)).length;
    const bEvidence = countWords(before.entries, /比如|例如|证据|数据|案例/);
    const aEvidence = countWords(after.entries, /比如|例如|证据|数据|案例/);
    const bBoundary = countWords(before.entries, /但是|边界|例外|前提|反例/);
    const aBoundary = countWords(after.entries, /但是|边界|例外|前提|反例/);
    dims.push({
      key: 'evidence_usage',
      label: GROWTH_DIMENSION_LABEL.evidence_usage,
      sourceKind: 'system',
      before: { period: beforeLabel, detail: `${bEvidence} 条提到论据/案例`, examples: before.entries.filter((e) => /比如|证据|案例/.test(e.text)).slice(0, 2).map((e) => clip(e.text, 50)) },
      after: { period: afterLabel, detail: `${aEvidence} 条提到论据/案例`, examples: after.entries.filter((e) => /比如|证据|案例/.test(e.text)).slice(0, 2).map((e) => clip(e.text, 50)) },
      method: '统计原文中论据类词语出现情况；不做质量打分。',
      openPart: '论据是否可靠仍需查证，系统不判断事实真伪。',
    });
    dims.push({
      key: 'counter_boundary',
      label: GROWTH_DIMENSION_LABEL.counter_boundary,
      sourceKind: 'system',
      before: { period: beforeLabel, detail: `${bBoundary} 条提到边界/反例`, examples: before.entries.filter((e) => /但是|边界|例外|反例/.test(e.text)).slice(0, 2).map((e) => clip(e.text, 50)) },
      after: { period: afterLabel, detail: `${aBoundary} 条提到边界/反例`, examples: after.entries.filter((e) => /但是|边界|例外|反例/.test(e.text)).slice(0, 2).map((e) => clip(e.text, 50)) },
      method: '统计原文中转折与限定词出现情况；只描述是否出现，不评价思考深度。',
      openPart: '边界意识是否到位，取决于具体议题，由你判断。',
    });
  }

  // 主题范围：用记录类型与主题词覆盖数描述范围，不按记录多少判优劣。
  const typeSet = (d: PeriodData) => [...new Set(d.entries.map((e) => e.type).filter(Boolean))];
  dims.push({
    key: 'theme_range',
    label: GROWTH_DIMENSION_LABEL.theme_range,
    sourceKind: 'system',
    before: { period: beforeLabel, detail: `涉及记录类型：${typeSet(before).join('、') || '未标注'}`, examples: sources(before).slice(0, 2) },
    after: { period: afterLabel, detail: `涉及记录类型：${typeSet(after).join('、') || '未标注'}`, examples: sources(after).slice(0, 2) },
    method: '按记录的真实类型标签统计覆盖范围；类型更多不等于更好。',
    openPart: '范围广或专各有取舍，取决于你的目标。',
  });

  // 从记录到作品的路径：真实 Topic/作品数（不是「成长更好」的依据）。
  dims.push({
    key: 'record_to_work',
    label: GROWTH_DIMENSION_LABEL.record_to_work,
    sourceKind: 'system',
    before: { period: beforeLabel, detail: `选题 ${before.topicTitles.length} 条、作品 ${before.outputTitles.length} 件`, examples: before.outputTitles.slice(0, 2) },
    after: { period: afterLabel, detail: `选题 ${after.topicTitles.length} 条、作品 ${after.outputTitles.length} 件`, examples: after.outputTitles.slice(0, 2) },
    method: '统计当前真实存在的选题与作品；数量只描述路径是否存在，不判定成长好坏。',
    openPart: '作品质量需由真实读者反馈或你自己的复盘判断。',
  });

  // 数据安全的维度：AI 反馈统计由调用方传入；这里只给占位结构，避免编造。
  const safe = dims.filter((d) => !forbiddenPhraseIn(`${d.before.detail}${d.after.detail}${d.openPart}`));
  return safe;
}

export type GrowthReportInput = {
  ownerId: string;
  periodFrom: string;
  periodTo: string;
  compareFrom: string;
  compareTo: string;
  sourceKind?: 'system' | 'ai' | 'owner_confirmed' | 'reader' | 'platform';
};

/** 生成系统统计型成长报告。周期不足时如实给出「数据不足」维度，不编造对比。 */
export async function generateGrowthReport(input: GrowthReportInput): Promise<{
  fingerprint: string;
  dimensions: GrowthDimension[];
  degraded: boolean;
  reason: string;
}> {
  const before = await loadPeriod(input.ownerId, input.compareFrom, input.compareTo);
  const after = await loadPeriod(input.ownerId, input.periodFrom, input.periodTo);
  const fingerprint = sourceFingerprintOf([
    { id: 'before', textHash: before.fingerprint },
    { id: 'after', textHash: after.fingerprint },
  ]);
  if (before.entries.length === 0 || after.entries.length === 0) {
    return {
      fingerprint,
      dimensions: [],
      degraded: true,
      reason: '对比的两个时间段至少有一段没有真实记录，无法给出可观察的变化。',
    };
  }
  const dimensions = computeGrowthDimensions(before, after, `${input.compareFrom}～${input.compareTo}`, `${input.periodFrom}～${input.periodTo}`);
  return { fingerprint, dimensions, degraded: false, reason: '' };
}
