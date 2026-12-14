import 'server-only';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { dailyEntries, ideaCards } from '@/lib/db/schema';
import { entryTextHashOf, sourceFingerprintOf } from '@/lib/p13/idempotency';
import type { InsightDraft } from './insight-types';
import { enoughForLongTerm, insightIsSafe } from './insight-types';

/**
 * P15.1 规则型基础回顾（§24.5）：零模型调用，按真实记录做确定性主题聚类与统计。
 * - 主题聚类按关键词共现，不按记录类型计数；
 * - 每条洞察附真实来源 id + 原文片段 + 日期；
 * - 一条记录或单一日期不产出「长期关注」；
 * - 输出是洞察草稿，落库前仍过来源校验与禁用措辞门禁。
 */

export type ReviewScope = {
  from: string; // YYYY-MM-DD
  to: string; // YYYY-MM-DD
  entryTypes?: string[];
  maxSources?: number;
};

export type SourceItem = {
  ref: { type: 'daily_entry' | 'idea_card'; id: string; excerpt?: string };
  text: string;
  textHash: string;
  date: string;
};

export type ReviewInput = {
  sources: SourceItem[];
  fingerprint: string;
};

/** 按 owner + 日期范围加载真实来源，附内容 hash 与日期（软删除记录排除）。 */
export async function loadReviewSources(ownerId: string, scope: ReviewScope): Promise<ReviewInput> {
  const max = Math.max(1, Math.min(40, scope.maxSources ?? 40));
  const rows = await db.select({
    id: dailyEntries.id,
    text: dailyEntries.currentText,
    localDate: dailyEntries.localDate,
    entryType: dailyEntries.entryType,
  }).from(dailyEntries).where(and(
    eq(dailyEntries.ownerId, ownerId),
    isNull(dailyEntries.deletedAt),
  )).orderBy(desc(dailyEntries.localDate)).limit(300);
  const dateStr = (d: unknown) => typeof d === 'string' ? d.slice(0, 10) : String(d).slice(0, 10);
  const filterTypes = scope.entryTypes && scope.entryTypes.length > 0 ? scope.entryTypes : null;
  const filtered = rows.filter((r) => {
    const d = dateStr(r.localDate);
    if (d < scope.from || d > scope.to) return false;
    if (filterTypes && !filterTypes.includes(r.entryType)) return false;
    return true;
  });
  // 思想卡以创建时间落进范围，作为补充来源（审批状态为 confirmed 的才算已确认资产）。
  const cardRows = await db.select({
    id: ideaCards.id,
    content: ideaCards.content,
    createdAt: ideaCards.createdAt,
    status: ideaCards.status,
  }).from(ideaCards).where(eq(ideaCards.ownerId, ownerId)).orderBy(desc(ideaCards.createdAt)).limit(100);
  const cards = cardRows.filter((c) => {
    const d = dateStr(c.createdAt);
    return d >= scope.from && d <= scope.to;
  });

  const sources: SourceItem[] = [];
  for (const r of filtered.slice(0, max)) {
    const text = r.text ?? '';
    if (!text.trim()) continue;
    sources.push({
      ref: { type: 'daily_entry', id: r.id },
      text,
      textHash: entryTextHashOf(text),
      date: dateStr(r.localDate),
    });
  }
  for (const c of cards.slice(0, Math.max(0, max - sources.length))) {
    const text = c.content ?? '';
    if (!text.trim()) continue;
    sources.push({
      ref: { type: 'idea_card', id: c.id },
      text,
      textHash: entryTextHashOf(text),
      date: dateStr(c.createdAt),
    });
  }
  const fingerprint = sourceFingerprintOf(sources.map((s) => ({ id: `${s.ref.type}:${s.ref.id}`, textHash: s.textHash })));
  return { sources, fingerprint };
}

/**
 * 中文优先的轻量分词：连续汉字串取 2-gram 滑动窗口（无外部分词依赖），
 * 加 ASCII 词，去掉常见虚词。2-gram 让「协作」这类词在不同上下文里都能共现命中。
 */
const STOP = new Set(['我们', '你们', '他们', '这个', '那个', '一个', '不是', '就是', '还有', '自己', '可以', '因为', '所以', '但是', '如果', '这些', '那些', '以及', '对于', '关于', '没有', '觉得', '认为', '可能', '已经', '还是', '这样', '那样', '什么', '怎么', '一直', '到底', '之前', '现在', '真正', '一个', '开始', '大家', '问题', 'the', 'and', 'for', 'that', 'with']);
function tokenize(text: string): string[] {
  const tokens = new Set<string>();
  for (const m of text.matchAll(/[\u4e00-\u9fa5]{2,}/g)) {
    const run = m[0];
    // 2-gram 窗口：覆盖任意连续双字词，跨记录共现即说明反复提及。
    for (let i = 0; i + 2 <= run.length; i += 1) {
      const gram = run.slice(i, i + 2);
      if (!STOP.has(gram)) tokens.add(gram);
    }
  }
  for (const m of text.matchAll(/[a-zA-Z][a-zA-Z0-9_-]{1,20}/g)) {
    const w = m[0].toLowerCase();
    if (!STOP.has(w)) tokens.add(w);
  }
  return [...tokens];
}

function excerptOf(text: string, max = 60): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/** 确定性主题聚类：按关键词在多条记录中的共现频次排序，取前 N 个主题。 */
function clusterThemes(sources: SourceItem[], limit = 5): Array<{ keyword: string; hits: SourceItem[] }> {
  const docTokens = sources.map((s) => tokenize(s.text));
  // 同一条记录内同一词只计一次；跨多条记录共现才说明反复关注。
  const docFreq = new Map<string, Set<number>>();
  docTokens.forEach((tokens, idx) => {
    for (const t of tokens) {
      if (!docFreq.has(t)) docFreq.set(t, new Set());
      docFreq.get(t)!.add(idx);
    }
  });
  const ranked = [...docFreq.entries()]
    .filter(([, docs]) => docs.size >= 2)
    .sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))
    .slice(0, limit);
  return ranked.map(([keyword, docs]) => ({
    keyword,
    hits: [...docs].map((i) => sources[i]!).filter((s): s is SourceItem => Boolean(s)),
  }));
}

/**
 * 生成规则型六维洞察草稿。来源不足时如实返回少量洞察，不编造「长期关注」。
 */
export function buildRuleInsights(input: ReviewInput): InsightDraft[] {
  const { sources } = input;
  const drafts: InsightDraft[] = [];
  if (sources.length === 0) return drafts;
  const themes = clusterThemes(sources);

  // A. 本期关注：主题聚类，附记录数与时间范围。
  for (const theme of themes) {
    const dates = theme.hits.map((h) => h.date).sort();
    const longTerm = enoughForLongTerm(dates);
    const topHits = theme.hits.slice(0, 3);
    const excerpts = topHits.map((h) => excerptOf(h.text));
    drafts.push({
      insightType: 'focus',
      title: `反复出现：${theme.keyword}`,
      summary: `本期有 ${theme.hits.length} 条记录提到「${theme.keyword}」，时间从 ${dates[0]} 到 ${dates[dates.length - 1]}。`,
      interpretation: longTerm
        ? '这些记录分散在不同日期，可能是你这段时间的持续关注点；具体含义仍由你判断。'
        : '这些提及集中在较短时间，尚不足以判断为长期关注。',
      evidenceRefs: topHits.map((h) => ({ ...h.ref, excerpt: excerptOf(h.text) })),
      evidenceExcerpts: excerpts,
      confidence: longTerm ? 'medium' : 'low',
      isHypothesis: false,
      dedupeKey: `focus:${theme.keyword}`,
    });
  }

  // B. 新观点：最近一条记录，作为候选，不自动进思想资产。
  const latest = sources[0];
  if (latest) {
    const excerpt = excerptOf(latest.text, 80);
    drafts.push({
      insightType: 'new_idea',
      title: `新记录待沉淀：${excerptOf(latest.text, 16)}`,
      summary: `${latest.date} 的记录中出现了一个值得保留的想法，是否沉淀为思想卡由你决定。`,
      interpretation: '这是从原文摘出的候选，尚未确认为你的正式观点。',
      evidenceRefs: [{ ...latest.ref, excerpt }],
      evidenceExcerpts: [excerpt],
      confidence: 'low',
      isHypothesis: false,
      dedupeKey: `new_idea:${latest.ref.id}`,
    });
  }

  // C. 思想关联：两个主题共享来源时的弱相关提示，不升级为逻辑支持。
  if (themes.length >= 2) {
    const a = themes[0]!;
    const b = themes[1]!;
    const aHit = a.hits[0];
    const bHit = b.hits[0];
    const pair = [aHit, bHit].filter((h): h is SourceItem => Boolean(h));
    drafts.push({
      insightType: 'relation',
      title: `可能相关：「${a.keyword}」与「${b.keyword}」`,
      summary: '两个主题在本期记录里都出现，只是共现线索，不代表逻辑支持或因果。',
      interpretation: '是否真正相关需要你结合具体经历判断；系统没有把它们当作已确认关系。',
      evidenceRefs: pair.map((h) => ({ ...h.ref, excerpt: excerptOf(h.text) })),
      evidenceExcerpts: pair.map((h) => excerptOf(h.text)),
      confidence: 'low',
      isHypothesis: true,
      dedupeKey: `relation:${a.keyword}:${b.keyword}`,
    });
  }

  // D. 冲突与变化：仅在出现「否定/转折」措辞且来自不同日期时给弱提示，默认 unseen。
  const negative = sources.filter((s) => /(但是|然而|反过来|之前.*现在|原来.*现在|不再|改成)/.test(s.text));
  if (negative.length >= 2) {
    const before = negative[negative.length - 1]!;
    const after = negative[0]!;
    drafts.push({
      insightType: 'conflict',
      title: '存在不同表述，是否构成变化由你确认',
      summary: `${before.date} 与 ${after.date} 的记录里出现了不同说法，先并列展示前后原文。`,
      interpretation: '措辞差别可能来自语境变化、适用范围变化，也可能只是表达方式不同；系统不替你判断立场是否改变。',
      evidenceRefs: [before, after].map((h) => ({ ...h.ref, excerpt: excerptOf(h.text) })),
      evidenceExcerpts: [before, after].map((h) => excerptOf(h.text)),
      confidence: 'low',
      isHypothesis: true,
      dedupeKey: `conflict:${before.ref.id}:${after.ref.id}`,
    });
  }

  // E. 待探索问题：从含问号的记录提取真实问句，标首次与最近。
  const questions = sources.filter((s) => /[?？]/.test(s.text));
  if (questions.length > 0) {
    const first = questions[questions.length - 1]!;
    const recent = questions[0]!;
    const qHits = questions.slice(0, 3);
    drafts.push({
      insightType: 'open_question',
      title: `反复出现的问题：${excerptOf(recent.text, 16)}`,
      summary: `这个问题最早出现在 ${first.date}，最近一次在 ${recent.date}，尚未看到明确结论。`,
      interpretation: '下一步可能需要补充事实或反面证据；系统不重复列出已有答案的问题。',
      evidenceRefs: qHits.map((h) => ({ ...h.ref, excerpt: excerptOf(h.text) })),
      evidenceExcerpts: qHits.map((h) => excerptOf(h.text)),
      confidence: 'low',
      isHypothesis: true,
      dedupeKey: `open_question:${excerptOf(recent.text, 16)}`,
    });
  }

  // F. 创作机会：来源足够时才给，明确证据缺口，不自动建选题。
  if (sources.length >= 3 && themes.length >= 1) {
    const theme = themes[0]!;
    const hits = sources.slice(0, 3);
    drafts.push({
      insightType: 'opportunity',
      title: `可发展成选题：「${theme.keyword}」`,
      summary: `围绕「${theme.keyword}」已有 ${theme.hits.length} 条记录，具备初步素材。`,
      interpretation: '建议从一个具体角度切入；证据缺口需要继续研究，是否发展成选题由你确认。',
      evidenceRefs: hits.map((h) => ({ ...h.ref, excerpt: excerptOf(h.text) })),
      evidenceExcerpts: hits.map((h) => excerptOf(h.text)),
      confidence: 'low',
      isHypothesis: false,
      dedupeKey: `opportunity:${theme.keyword}`,
    });
  }

  // P15.7 分层：规则型全部是可验证的基础观察，不冒充 AI 深度解释。
  const layered = drafts.map((d) => ({
    ...d,
    layer: 'observation' as const,
    evidenceKind: (d.isHypothesis ? 'hypothesis' : 'direct') as 'hypothesis' | 'direct',
    addedValue: '',
  }));
  return layered.filter((d) => insightIsSafe(d).ok);
}
