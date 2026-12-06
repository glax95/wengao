/**
 * 教练引擎（规则版）。
 *
 * 设计前提：教练只做四件事——提问、质疑、判定、指路。
 * 它不产出任何可以粘进书稿的句子，因此不存在「AI 代写」这条路径。
 * 这不是靠提示词约束，而是靠数据结构：这里返回的类型里没有「正文」字段。
 *
 * 以后接大模型时，替换的也只是「问题怎么措辞」，不是「谁写正文」。
 */

import { EDITORIAL_RULES, ruleById } from '@/lib/standard/rules';
import { countHan, splitParagraphs, type GateReport } from '@/lib/standard/gates';
import { QUESTION_BANK, type QuestionItem, type QuestionTag } from '@/lib/coach/questions';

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
};

/** 教练守则：界面上原样展示，用户随时可以核对它有没有越界。 */
export const COACH_CONSTITUTION = [
  '不写句子：任何一段可以直接粘进书稿的文字，都不该由教练给出。',
  '只指位置：问题要指到具体那一句，不泛泛说「可以更好」。',
  '只问不答：把答案留给你，因为那是你的经验。',
  '不给分数：只报哪几条没过，不报「质量 92 分」。',
];

function quoteOf(text: string, max = 26): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max)}…`;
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
}): CoachBrief {
  const { chapter, report } = input;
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

  // 追问：取当前最弱的两条标准，用它们的入口问题
  const weakRules = report.items
    .filter((i) => i.level === 'fail')
    .map((i) => i.ruleId)
    .filter((id, index, arr) => arr.indexOf(id) === index)
    .slice(0, 2);

  const questions: string[] = [];
  for (const id of weakRules) {
    const rule = ruleById(id);
    const ask = rule?.ask[chapter.idx % rule.ask.length];
    if (ask) questions.push(ask);
  }
  const fallback = QUESTION_BANK.filter((q) => q.tag === 'mechanism' || q.tag === 'boundary');
  for (const item of fallback) {
    if (questions.length >= 3) break;
    if (!questions.includes(item.text)) questions.push(item.text);
  }

  // 下一步：只给一件，按优先级
  const failOf = (key: string) => report.items.find((i) => i.key === key && i.level === 'fail');
  let next: string;
  if (!chapter.claim.trim()) {
    next = '先写这一章的要点：30–60 字，一句能被反驳的结论。';
  } else if (failOf('claim-length')) {
    next = '把要点改到 30–60 字，再往下写正文。';
  } else if (report.aiClang.length > 0) {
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
    report.failCount === 0
      ? '门禁全过，可以进审校。'
      : `${report.failCount} 项没过。先解决「${report.items.find((i) => i.level === 'fail')?.label ?? '要点'}」。`;

  return {
    verdict,
    marks: marks.slice(0, 4),
    questions: questions.slice(0, 3),
    next,
    focusRuleId: weakRules[0] ?? 'prose',
  };
}

/** 访谈出题：优先没问过的类型，其次问得最少的类型。 */
export function pickInterviewQuestions(input: {
  answeredTags: QuestionTag[];
  askedTexts: string[];
  count?: number;
  seed?: number;
}): QuestionItem[] {
  const count = input.count ?? 3;
  const seed = input.seed ?? 0;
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
    const pool = QUESTION_BANK.filter((q) => q.tag === tag && !input.askedTexts.includes(q.text));
    const pick = pool[seed % pool.length];
    if (!pick) continue;
    picked.push(pick);
  }
  if (picked.length < count) {
    const rest = QUESTION_BANK.filter(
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

/** 审校页顶部的一句话：这本书离可交付还有多远。 */
export function bookReadiness(input: {
  chapters: { claim: string; body: string; ready: boolean }[];
  project: CoachProject;
}): { score: number; label: string; note: string } {
  const total = input.chapters.length;
  if (total === 0) {
    return { score: 0, label: '还没开始', note: '先去章纲页立第一章。' };
  }
  const ready = input.chapters.filter((c) => c.ready).length;
  const gaps = projectGaps(input.project).length;
  const score = Math.round(((ready / total) * 0.8 + (gaps === 0 ? 0.2 : 0)) * 100);
  const label = score >= 80 ? '接近可交付' : score >= 40 ? '写到一半' : '刚起步';
  const note =
    gaps > 0
      ? `立项还有 ${gaps} 项没填，先补它，再谈章节。`
      : `${ready} / ${total} 章过了机械门禁，剩下的是审校。`;
  return { score, label, note };
}

/** 标准页与教练面板共用：每条标准当前的状态。 */
export function ruleStatusFromReport(report: GateReport): Record<string, 'pass' | 'fail' | 'idle'> {
  const status: Record<string, 'pass' | 'fail' | 'idle'> = {};
  for (const rule of EDITORIAL_RULES) status[rule.id] = 'idle';
  for (const item of report.items) {
    if (item.level === 'fail') status[item.ruleId] = 'fail';
    else if (item.level === 'pass' && status[item.ruleId] !== 'fail') status[item.ruleId] = 'pass';
  }
  return status;
}
