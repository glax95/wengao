/**
 * 写作 DNA 五维画像（P3，文档二第二部分）。
 *
 * 纪律：
 * - 确定性、可回归——全部从作者真实文本统计，不调 LLM；
 * - 不编造——证据必须是原文里真实出现的片段或可数事实，样本不足就明确说样本不足，
 *   不拿模板句子冒充作者风格；
 * - 不给总分——五维各自独立，不聚合成一个「写作水平分」。
 *
 * 五维（文档二）：语言习惯 / 表达方式 / 文章结构 / 思想特点 / 个人特色。
 */

import type { IdeaCardRow } from '@/lib/db/schema';

export const DNA_DIMENSIONS = ['语言习惯', '表达方式', '文章结构', '思想特点', '个人特色'] as const;
export type DnaDimension = (typeof DNA_DIMENSIONS)[number];

export type DnaResult = {
  /** 五维 0–100 读数；这里表示「该特征的显著程度」，不是水平分、不聚合 */
  dimensions: Record<string, number>;
  /** 每维证据：真实文本片段或可数事实；样本不足时写明 */
  evidence: Record<string, string>;
  /** 参与统计的作品/段落数，供前端判断是否足够可信 */
  sampleCount: number;
};

/** 按标点切句，只保留有内容的句子。 */
function sentences(text: string): string[] {
  return text
    .split(/[。！？!?\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function hanCount(text: string): number {
  return (text.match(/[\u4e00-\u9fa5]/g) ?? []).length;
}

function ratio(part: number, total: number): number {
  return total === 0 ? 0 : Math.round((part / total) * 100);
}

/**
 * 从作者正文与素材卡计算五维画像。
 * @param bodies 作者正文（章节 body + claim），必须是作者已写内容，不含 AI 草稿
 * @param cards  作者素材卡，用于「思想特点」的主题统计；只统计 source in (user, confirmed) 且未排除的
 */
export function computeDna(bodies: string[], cards: IdeaCardRow[]): DnaResult {
  const corpus = bodies.filter((b) => b.trim().length > 0).join('\n');
  const sents = sentences(corpus);
  const totalHan = hanCount(corpus);
  const dimensions: Record<string, number> = {};
  const evidence: Record<string, string> = {};

  // 样本不足：宁可如实说，也不编画像。
  if (sents.length < 3 || totalHan < 60) {
    for (const dim of DNA_DIMENSIONS) {
      dimensions[dim] = 0;
      evidence[dim] = '样本不足：至少需要 3 句、60 字以上作者正文才能生成画像，目前不臆测。';
    }
    return { dimensions, evidence, sampleCount: sents.length };
  }

  // 1. 语言习惯：长短句比例 + 口语化程度。读数=口语/短句倾向显著度。
  const lengths = sents.map(hanCount);
  const shortCount = lengths.filter((n) => n > 0 && n <= 12).length;
  const longCount = lengths.filter((n) => n > 40).length;
  const colloquialMarks = (corpus.match(/[呢吗吧啊嘛呀哦嗯]|其实|反正|说白了|其实吧/g) ?? []).length;
  const shortRatio = ratio(shortCount, sents.length);
  const colloquialRatio = ratio(colloquialMarks, sents.length);
  dimensions['语言习惯'] = Math.min(100, Math.round(shortRatio * 0.6 + colloquialRatio * 0.4));
  const avg = Math.round(totalHan / sents.length);
  evidence['语言习惯'] =
    `作者正文 ${sents.length} 句、共 ${totalHan} 字，平均句长 ${avg} 字；` +
    `短句（≤12 字）${shortCount} 句、长句（>40 字）${longCount} 句；` +
    `口语标记 ${colloquialMarks} 处（句均 ${colloquialRatio}%）。`;

  // 2. 表达方式：从可数的表达标记推断倾向，证据给出命中词频，不贴标签式断言。
  const markers: Array<[string, RegExp]> = [
    ['直接判断', /(其实|显然|我认为|事实上|说到底|归根结底|一句话)/g],
    ['理性分析', /(因为|所以|因此|证据|数据|逻辑|前提|条件|推论)/g],
    ['叙事', /(那天|后来|有一次|我记得|当时|首先然后)/g],
    ['情绪/立场', /(荒谬|可笑|值得|可惜|愤怒|庆幸|强烈|坚决)/g],
  ];
  const styleHits = markers.map(([label, re]) => ({
    label,
    count: (corpus.match(re) ?? []).length,
  }));
  const topStyle = [...styleHits].sort((a, b) => b.count - a.count)[0];
  const totalMarks = styleHits.reduce((sum, h) => sum + h.count, 0);
  dimensions['表达方式'] = totalMarks === 0 ? 0 : ratio(topStyle?.count ?? 0, totalMarks);
  evidence['表达方式'] =
    totalMarks === 0
      ? '未在正文中发现可归类的表达标记，不下结论。'
      : `表达标记统计：${styleHits.map((h) => `${h.label} ${h.count} 处`).join('；')}。相对最突出的是「${topStyle?.label ?? '—'}」，仅表示用词倾向，不代表 quality。`;

  // 3. 文章结构：看段落首句是否「结论先行」、是否有总结段。
  const paragraphs = corpus
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => hanCount(p) >= 10);
  const openerConclusion = paragraphs.filter((p) => /(其实|核心|关键|结论|我认为|一句话|说到底|首先)/.test(p.slice(0, 18))).length;
  const hasSummary = /(总之|综上|最后|因此|所以|归根结底|总结)/.test(paragraphs[paragraphs.length - 1]?.slice(0, 30) ?? '');
  const structureScore = ratio(openerConclusion, Math.max(1, paragraphs.length));
  dimensions['文章结构'] = Math.min(100, structureScore + (hasSummary ? 15 : 0));
  evidence['文章结构'] =
    `有效段落 ${paragraphs.length} 段；其中 ${openerConclusion} 段以结论/关键判断开头（结论先行倾向 ${structureScore}%）；` +
    `末段${hasSummary ? '出现' : '未出现'}明确的收束标记。`;

  // 4. 思想特点：只统计作者亲口/已确认且未排除的思想对象，AI 推断与排除项不冒充作者主题。
  const ownCards = cards.filter(
    (c) => (c.source === 'user' || c.source === 'confirmed') && c.status !== 'excluded',
  );
  const tagCounts = new Map<string, number>();
  for (const card of ownCards) {
    const tag = card.tag || '未分类';
    tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
  }
  const topTags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const thoughtScore = ownCards.length === 0 ? 0 : Math.min(100, Math.round((topTags[0]?.[1] ?? 0) / ownCards.length * 100));
  dimensions['思想特点'] = thoughtScore;
  evidence['思想特点'] =
    ownCards.length === 0
      ? '尚无作者本人素材卡，不推测思想主题。'
      : `作者本人素材卡 ${ownCards.length} 条，主题分布：${topTags.map(([t, n]) => `${t}(${n})`).join('、')}。占比最高主题 ${thoughtScore}%，仅表示关注密度。`;

  // 5. 个人特色：案例/数字/引用密度——是否有具体经验支撑而非空泛议论。
  const caseMarks = (corpus.match(/[「"]|据说|例如|比如|有一次|我见过|数据显示|%|％|\d{2,}/g) ?? []).length;
  const caseDensity = ratio(caseMarks, sents.length);
  dimensions['个人特色'] = Math.min(100, caseDensity);
  evidence['个人特色'] =
    `正文 ${sents.length} 句中出现案例/数字/引用标记 ${caseMarks} 处（句均 ${caseDensity}%），` +
    `反映具体经验与佐证的密度；不评价好坏。`;

  return { dimensions, evidence, sampleCount: sents.length };
}

/** 空画像：给新用户一个明确的「未生成」状态，而不是一堆 0 分被误读为水平差。 */
export function emptyDna(): DnaResult {
  const dimensions: Record<string, number> = {};
  const evidence: Record<string, string> = {};
  for (const dim of DNA_DIMENSIONS) {
    dimensions[dim] = 0;
    evidence[dim] = '尚未生成。写完作品后，画像会从你的真实文本统计得出。';
  }
  return { dimensions, evidence, sampleCount: 0 };
}
