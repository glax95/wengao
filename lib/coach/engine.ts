/**
 * 教练引擎（规则版 → AI 原生工作台地基）。
 *
 * P0 起，这里同时承载两条路径：
 * - 默认路径（不传驾驶等级）：仍只做提问、质疑、判定、指路，不产出正文；
 * - 协作/自动路径（buildBrief 传入 driveLevel ≥ L2）：可从外部 Agent 注入带
 *   source/trace 的建议段落（DraftSuggestion），但引擎本身不凭空生成句子。
 *
 * 无论哪条路径，「无依据生成都不允许落库」由数据结构保证：建议段落的 trace 必填，
 * 空 trace 会被 filterDrafts 剔除。这是从「不代写」到「可代写但必须可溯源」的松绑。
 */

import { DEFAULT_RULES } from '@/lib/standard/default-rules';
import { ruleById, type EditorialRule } from '@/lib/standard/rules';
import { countHan, splitParagraphs, type GateReport } from '@/lib/standard/gates';
import { QUESTION_BANK, type QuestionItem, type QuestionTag } from '@/lib/coach/questions';
import { allowsDraft, type DraftSuggestion } from '@/lib/agent/types';

export type CoachProject = {
  id: string;
  title: string;
  premise: string;
  reader: string;
  promise: string;
  modelType: string;
  frameworkName: string;
  frameworkParts: string[];
  boundary: string;
};

export type CoachChapter = {
  idx: number;
  title: string;
  claim: string;
  body: string;
  gap: string;
};

export type CoachMark = {
  /** 从作者自己稿子里摘出来的原句，只用于定位，不改写 */
  quote: string;
  /** 问题出在哪 */
  issue: string;
  /** 属于哪条标准 */
  ruleId: string;
  /** 用作者的原句反问一句 */
  question: string;
};

export type CoachBrief = {
  /** 一句话判断，不夸也不安慰 */
  verdict: string;
  marks: CoachMark[];
  questions: string[];
  next: string;
  focusRuleId: string;
  /**
   * 协作/自动挡下由 Agent 注入的建议段落。默认路径为空数组。
   * 每条必须带非空 trace 与 source，否则由 filterDrafts 剔除。
   */
  drafts: DraftSuggestion[];
};

/**
 * 工作台守则：界面上原样展示，用户随时可以核对 Agent 有没有越界。
 * 由旧「不代写」四条改写为 AI 原生三原则（思想优先 / 来源可溯 / 不伪造事实）。
 */
export const COACH_CONSTITUTION = [
  '思想优先：AI 把你的观点变成文章，不替你产生观点。',
  '来源可溯：每段 AI 草稿都要能指回你的原话、素材或规则，指不回就不落库。',
  '不伪造事实：没有依据就写「没有依据」，不编造案例、数字与引用。',
  '签字归你：核心规则由你确认才算过；AI 自判可一键推翻。',
];

function quoteOf(text: string, max = 26): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max)}…`;
}

/**
 * 过滤掉无依据的建议段落：trace 为空或 source 非法的草稿一律不进 brief。
 * 这是「无依据生成拒绝落库」在朱批层的硬闸门，与驾驶等级无关，始终生效。
 */
export function filterDrafts(drafts: DraftSuggestion[] | undefined): DraftSuggestion[] {
  if (!Array.isArray(drafts)) return [];
  const sources = new Set(['user', 'knowledge', 'external', 'ai']);
  return drafts.filter(
    (d) =>
      typeof d?.text === 'string' &&
      d.text.trim().length > 0 &&
      Array.isArray(d.trace) &&
      d.trace.some((t) => typeof t === 'string' && t.trim().length > 0) &&
      sources.has(d.source),
  );
}

const DATE_OR_NUMBER_RE = /\d|[一二三四五六七八九十]{1,3}(?:年|月|日|岁|次|个|天|周)/;
const CAUSAL_RE = /因为|原因在于|这意味着|所以|因此|导致|之所以|由此|才会/;

/** 找一段「只有结论、没有因果、也没有具体细节」的段落，用来质问。 */
function pickBareClaim(body: string): string | null {
  const paragraphs = splitParagraphs(body).filter((p) => countHan(p) >= 40);
  const bare = paragraphs.filter((p) => !CAUSAL_RE.test(p) && !DATE_OR_NUMBER_RE.test(p));
  if (bare.length === 0) return null;
  return bare.sort((a, b) => countHan(b) - countHan(a))[0] ?? null;
}

/** 找一段长、却没有一个具体数字或时间点的段落。 */
function pickVagueParagraph(body: string): string | null {
  const paragraphs = splitParagraphs(body).filter((p) => countHan(p) >= 120);
  const vague = paragraphs.filter((p) => !DATE_OR_NUMBER_RE.test(p));
  if (vague.length === 0) return null;
  return vague[0] ?? null;
}

function pickLongestSentence(body: string): string | null {
  const sentences = body
    .split(/[。！？\n]/)
    .map((s) => s.trim())
    .filter((s) => countHan(s) > 80);
  if (sentences.length === 0) return null;
  return sentences.sort((a, b) => countHan(b) - countHan(a))[0] ?? null;
}

/** 立项阶段的缺口：缺一项就问一项，不问第二遍。 */
export function projectGaps(project: CoachProject): string[] {
  const gaps: string[] = [];
  if (!project.premise.trim()) gaps.push('命题：这本书只解决哪一个问题？');
  if (!project.reader.trim()) gaps.push('读者：谁在什么处境下会读它？');
  if (!project.promise.trim()) gaps.push('承诺：读者读完当天能做成哪件事？');
  if (!project.modelType.trim()) gaps.push('模型类型：这本书用六族十五类里的哪一类？');
  if (!project.frameworkName.trim()) gaps.push('框架名：3–5 字，能写进「这本书反复只用「X」框架」。');
  if (project.frameworkParts.filter((p) => p.trim()).length < 3)
    gaps.push('框架部件：至少 3 个，每个都要能复述。');
  if (!project.boundary.trim()) gaps.push('边界：这套方法什么时候不成立？');
  return gaps;
}

/**
 * 生成一份「朱批」：判断、批注、追问、下一步。
 * 全部由稿子的实际状态推导，不含任何生成式文本。
 */
export function buildBrief(input: {
  project: CoachProject;
  chapter: CoachChapter;
  report: GateReport;
  chapterCount: number;
  rules?: EditorialRule[];
  /** 驾驶等级；仅用于决定是否接纳注入草稿，不影响默认判定链路 */
  driveLevel?: import('@/lib/agent/types').DriveLevel;
  /** 由外部 Agent 注入的建议段落；引擎不生成，只按来源纪律过滤 */
  drafts?: DraftSuggestion[];
}): CoachBrief {
  const { chapter, report } = input;
  const drafts = allowsDraft(input.driveLevel) ? filterDrafts(input.drafts) : [];
  const rules = input.rules ?? DEFAULT_RULES;
  const enabledIds = new Set(rules.map((r) => r.id));
  const marks: CoachMark[] = [];

  // 1. AI 腔：直接摘出命中的词，让作者自己改
  for (const hit of report.aiClang.slice(0, 2)) {
    marks.push({
      quote: hit.text,
      issue: `AI 腔：${hit.kind}`,
      ruleId: 'prose',
      question: '把这一处换成一个具体的人、时间、数字或动作，删掉这个说法之后，这句话还成立吗？',
    });
  }

  // 2. 要点不在 30–60 字
  if (report.claimHan > 0 && (report.claimHan < 30 || report.claimHan > 60)) {
    marks.push({
      quote: quoteOf(chapter.claim),
      issue: `本章要点 ${report.claimHan} 字，标准是 30–60 字`,
      ruleId: 'claim',
      question:
        report.claimHan < 30
          ? '这句话里缺的是条件还是结果？补上它，读者才知道你在什么范围内下这个判断。'
          : '这句话里其实有几个判断？只留一个，其余放到小节里。',
    });
  }

  // 3. 只有结论没有因果
  if (!CAUSAL_RE.test(chapter.body) && countHan(chapter.body) > 200) {
    const bare = pickBareClaim(chapter.body);
    if (bare) {
      marks.push({
        quote: quoteOf(bare),
        issue: '这段只有结论，没有「为什么」',
        ruleId: 'mechanism',
        question: '读者会问：凭什么？把中间那一环补出来——A 之后具体发生了什么，才有 B？',
      });
    }
  }

  // 4. 长而空：没有一个具体数字或时间
  const vague = pickVagueParagraph(chapter.body);
  if (vague) {
    marks.push({
      quote: quoteOf(vague),
      issue: '这一段没有一个具体的人、时间或数字',
      ruleId: 'evidence',
      question: '这 100 多字里，哪一句是你亲眼见的？把那一句留下，其余删掉再重写。',
    });
  }

  // 5. 缺失效条件
  if (!report.items.some((i) => i.key === 'boundary' && i.level === 'pass')) {
    marks.push({
      quote: chapter.title ? `第 ${chapter.idx} 章 · ${chapter.title}` : `第 ${chapter.idx} 章`,
      issue: '整章没有写「什么时候不成立」',
      ruleId: 'boundary',
      question: '这套做法在什么条件下会失灵？说一个你见过的现场，比补一句免责声明有用。',
    });
  }

  // 6. 超长句
  const longSentence = pickLongestSentence(chapter.body);
  if (longSentence && marks.length < 4) {
    marks.push({
      quote: quoteOf(longSentence, 30),
      issue: `一句话 ${countHan(longSentence)} 字，读者会断气`,
      ruleId: 'prose',
      question: '这句话里有几个动作？拆成两句，主语各是谁？',
    });
  }

  // 关闭的规则既不批注也不追问；自定义规则只问作者在规则里写下的入口问题。
  const activeMarks = marks.filter((m) => enabledIds.has(m.ruleId));
  const weakRules = report.items
    .filter((i) => i.level === 'fail')
    .map((i) => i.ruleId)
    .filter((id, index, arr) => arr.indexOf(id) === index)
    .slice(0, 2);

  const questions: string[] = [];
  for (const id of weakRules) {
    const rule = ruleById(id, rules);
    const ask = rule?.ask[chapter.idx % rule.ask.length];
    if (ask) questions.push(ask);
  }
  const fallback = QUESTION_BANK.filter(
    (q) => enabledIds.has(q.ruleId) && (q.tag === 'mechanism' || q.tag === 'boundary'),
  );
  for (const item of fallback) {
    if (questions.length >= 3) break;
    if (!questions.includes(item.text)) questions.push(item.text);
  }
  for (const rule of rules.filter((r) => r.ask.length > 0 && enabledIds.has(r.id))) {
    if (questions.length >= 3) break;
    const ask = rule.ask[chapter.idx % rule.ask.length];
    if (ask && !questions.includes(ask)) questions.push(ask);
  }

  // 下一步：只给一件，按优先级
  const failOf = (key: string) => report.items.find((i) => i.key === key && i.level === 'fail');
  let next: string;
  if (!chapter.claim.trim()) {
    next = '先写这一章的要点：30–60 字，一句能被反驳的结论。';
  } else if (failOf('claim-length')) {
    next = '把要点改到 30–60 字，再往下写正文。';
  } else if (failOf('ai-clang')) {
    next = `先清掉 ${report.aiClang.length} 处 AI 腔，它们会传染后面每一段。`;
  } else if (failOf('body-length')) {
    next = `还差 ${1100 - report.hanCount} 字。补一个具体案例的细节，不要注水。`;
  } else if (failOf('boundary') || failOf('misconception')) {
    next = '补一段边界：这套做法什么时候不成立，谁不适用。';
  } else if (failOf('causal')) {
    next = '挑一个主张，把「因为……所以……」补全。';
  } else if (report.failCount === 0) {
    next = '机械门禁全过。去审校页做一次独立判定，别自己给自己打分。';
  } else {
    next = '按门禁清单从上往下修，一次只修一项。';
  }

  const verdict =
    rules.length === 0 || report.total === 0
      ? '这本书没有启用可机械检测的规则，先去规则页选几条。'
      : report.failCount === 0
        ? '门禁全过，可以进审校。'
        : `${report.failCount} 项没过。先解决「${report.items.find((i) => i.level === 'fail')?.label ?? '要点'}」。`;

  return {
    verdict,
    marks: activeMarks.slice(0, 4),
    questions: questions.slice(0, 3),
    next,
    focusRuleId: weakRules[0] ?? rules[0]?.id ?? '',
    drafts,
  };
}

/** 访谈出题：优先没问过的类型，其次问得最少的类型。 */
export function pickInterviewQuestions(
  input: {
    answeredTags: QuestionTag[];
    askedTexts: string[];
    count?: number;
    seed?: number;
    extraQuestions?: QuestionItem[];
  },
  rules: EditorialRule[] = DEFAULT_RULES,
): QuestionItem[] {
  const count = input.count ?? 3;
  const seed = input.seed ?? 0;
  const enabledIds = new Set(rules.map((r) => r.id));
  const bank = [
    ...QUESTION_BANK.filter((q) => enabledIds.has(q.ruleId)),
    ...(input.extraQuestions ?? []).filter((q) => enabledIds.has(q.ruleId)),
  ];
  const counts = new Map<QuestionTag, number>();
  for (const tag of input.answeredTags) {
    counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  const order: QuestionTag[] = [
    'scene',
    'mechanism',
    'evidence',
    'boundary',
    'misconception',
    'action',
    'reader',
    'structure',
  ];
  const sorted = order
    .slice()
    .sort((a, b) => (counts.get(a) ?? 0) - (counts.get(b) ?? 0))
    .map((tag, i) => ({ tag, i }))
    .sort((a, b) => {
      const ca = counts.get(a.tag) ?? 0;
      const cb = counts.get(b.tag) ?? 0;
      if (ca !== cb) return ca - cb;
      return a.i - b.i;
    });

  const picked: QuestionItem[] = [];
  for (const { tag } of sorted) {
    if (picked.length >= count) break;
    const pool = bank.filter((q) => q.tag === tag && !input.askedTexts.includes(q.text));
    const pick = pool[seed % pool.length];
    if (!pick) continue;
    picked.push(pick);
  }
  if (picked.length < count) {
    const rest = bank.filter(
      (q) => !input.askedTexts.includes(q.text) && !picked.includes(q),
    );
    picked.push(...rest.slice(0, count - picked.length));
  }
  return picked;
}

/** 作者答得太短时，追问一句；答得够长就放行。 */
export function followUpFor(question: QuestionItem, answer: string): string | null {
  const han = countHan(answer);
  if (han === 0) return '先写一句，哪怕不完整。空白比写得差更贵。';
  if (han < 15) return question.followUps[0] ?? '再具体一点：给一个人名、一个时间，或一个数字。';
  const second = question.followUps[1];
  if (han < 40 && second) return second;
  return null;
}

/** 给访谈页用的「素材完整度」：八类素材各需要至少一条。 */
export function materialCoverage(answeredTags: QuestionTag[]): {
  tag: QuestionTag;
  count: number;
  done: boolean;
}[] {
  const required: QuestionTag[] = [
    'scene',
    'mechanism',
    'evidence',
    'boundary',
    'misconception',
    'action',
    'reader',
    'structure',
  ];
  return required.map((tag) => {
    const count = answeredTags.filter((t) => t === tag).length;
    return { tag, count, done: count > 0 };
  });
}
