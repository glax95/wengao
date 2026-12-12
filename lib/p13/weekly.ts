/**
 * P13.4 每周回顾引擎（确定性）：从真实 Daily Entry 生成可追溯要点，不调模型、不编造。
 * 每条要点带 source_entry_ids，可展开看来源；"反复出现"基于可验证的关键词计数。
 */

export type ReviewSource = {
  id: string;
  rawInput: string;
  currentText: string;
  localDate: string;
  entryType: string;
};

export type ReviewHighlight = {
  kind: 'overview' | 'recurring' | 'new_idea' | 'open_question' | 'potential';
  text: string;
  basis: 'derived' | 'unconfirmed';
  sourceEntryIds: string[];
  sourceDates: string[];
};

export type WeeklyProposal = {
  weekStart: string;
  weekEnd: string;
  insufficient: boolean;
  highlights: ReviewHighlight[];
  sourceEntryIds: string[];
};

/** 高频虚词不参与"反复出现"判断，避免把中文虚词当成主题。 */
const STOP_TERMS = new Set([
  '一个', '这个', '那个', '还是', '但是', '因为', '所以', '自己', '我们', '他们', '你们',
  '什么', '怎么', '可以', '没有', '就是', '真的', '感觉', '今天', '现在', '已经', '可能',
  '一直', '这些', '那些', '然后', '问题吗', '一个',
]);

/**
 * 机械片段计数：中文无空格，取 2~6 字连续片段；英文/数字仍按空格切词。
 * 只统计真实出现在原文里的片段，片段 → 出现过的不同记录 id。
 */
function termCounts(entries: ReviewSource[]): Map<string, string[]> {
  const map = new Map<string, Set<string>>();
  for (const e of entries) {
    const text = e.currentText.slice(0, 400);
    const seen = new Set<string>();
    const words = text
      .split(/[\s,，。、;；:：!！?？（）()\[\]]+/)
      .map((t) => t.trim())
      .filter((t) => /^[a-zA-Z0-9_-]{2,}$/.test(t));
    for (const word of words) seen.add(word);
    const runs = text.match(/[\u4e00-\u9fa5]{2,}/g) ?? [];
    for (const run of runs) {
      for (let size = 2; size <= Math.min(6, run.length); size += 1) {
        for (let i = 0; i + size <= run.length; i += 1) {
          const term = run.slice(i, i + size);
          if (!STOP_TERMS.has(term)) seen.add(term);
        }
      }
    }
    for (const t of seen) {
      if (!map.has(t)) map.set(t, new Set());
      map.get(t)!.add(e.id);
    }
  }
  return new Map([...map.entries()].map(([k, v]) => [k, [...v]]));
}

/**
 * 生成周回顾提案：数据不足时 insufficient=true 且 highlights 为空，不生成虚构总结。
 */
export function proposeWeeklyReview(
  entries: ReviewSource[],
  weekStart: string,
  weekEnd: string,
): WeeklyProposal {
  const active = entries.filter((e) => e.currentText.trim().length > 0);
  if (active.length === 0) {
    return { weekStart, weekEnd, insufficient: true, highlights: [], sourceEntryIds: [] };
  }

  const sourceEntryIds = active.map((e) => e.id);
  const dates = [...new Set(active.map((e) => e.localDate))].sort();
  const highlights: ReviewHighlight[] = [];

  // 1. 概览：只报真实数量与日期范围。
  highlights.push({
    kind: 'overview',
    text: `本周留下 ${active.length} 笔记录，分布在 ${dates.length} 天（${dates[0]} 至 ${dates[dates.length - 1]}）。`,
    basis: 'derived',
    sourceEntryIds,
    sourceDates: dates,
  });

  // 2. 反复出现：≥2 条不同记录里出现的词（可验证计数）。
  const counts = termCounts(active);
  const recurring = [...counts.entries()]
    .filter(([, ids]) => ids.length >= 2)
    .sort((a, b) => b[1].length - a[1].length || b[0].length - a[0].length)
    // 长片段优先，已选片段覆盖的短片段不再重复展示（例如"效率问题"与"效率"）。
    .reduce<Array<[string, string[]]>>((picked, candidate) => {
      const covered = picked.some(
        ([term, ids]) => ids.length >= candidate[1].length && term.includes(candidate[0]),
      );
      if (!covered) picked.push(candidate);
      return picked;
    }, [])
    .slice(0, 5);
  if (recurring.length > 0) {
    highlights.push({
      kind: 'recurring',
      text: `反复出现：${recurring.map(([term, ids]) => `${term}（${ids.length} 笔）`).join('、')}。`,
      basis: 'derived',
      sourceEntryIds: [...new Set(recurring.flatMap(([, ids]) => ids))],
      sourceDates: dates,
    });
  }

  // 3. 未解决问题：原文里带问号/为什么/如何的记录，逐条列出（原文照录，不推断）。
  const questions = active.filter((e) => /[?？]|为什么|如何|怎么|是否|问题/.test(e.currentText));
  if (questions.length > 0) {
    highlights.push({
      kind: 'open_question',
      text: `仍待解答的问题：${questions.map((e) => e.currentText.trim().slice(0, 60)).join('；')}`,
      basis: 'derived',
      sourceEntryIds: questions.map((e) => e.id),
      sourceDates: questions.map((e) => e.localDate),
    });
  }

  // 4. 潜在选题：记录类型标 idea 或含明确观点信号的条目（标 unconfirmed，不自动开题）。
  const potentials = active.filter((e) => e.entryType === 'idea' || /应该|主张|认为|值得写/.test(e.currentText));
  if (potentials.length > 0) {
    highlights.push({
      kind: 'potential',
      text: `可能值得继续发展：${potentials.map((e) => e.currentText.trim().slice(0, 60)).join('；')}`,
      basis: 'unconfirmed',
      sourceEntryIds: potentials.map((e) => e.id),
      sourceDates: potentials.map((e) => e.localDate),
    });
  }

  return { weekStart, weekEnd, insufficient: false, highlights, sourceEntryIds };
}

/** 提案闸门：无记录时不生成总结；每条要点必须有来源。 */
export function validateWeeklyProposal(raw: unknown): { ok: true; proposal: WeeklyProposal } | { ok: false; reason: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: '回顾提案不是对象' };
  const value = raw as Record<string, unknown>;
  if (typeof value.weekStart !== 'string' || typeof value.weekEnd !== 'string') {
    return { ok: false, reason: '缺少日期范围' };
  }
  if (value.insufficient === true) return { ok: true, proposal: value as unknown as WeeklyProposal };
  if (!Array.isArray(value.highlights)) return { ok: false, reason: '缺少要点列表' };
  for (const h of value.highlights as Record<string, unknown>[]) {
    if (!h || !Array.isArray(h.sourceEntryIds) || (h.sourceEntryIds as unknown[]).length === 0) {
      return { ok: false, reason: '每条要点必须有来源记录' };
    }
  }
  if ('score' in value || 'totalScore' in value) return { ok: false, reason: '回顾不给总分' };
  return { ok: true, proposal: value as unknown as WeeklyProposal };
}
