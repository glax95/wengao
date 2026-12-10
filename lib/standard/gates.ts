/**
 * 机械门禁：把「写得好不好」里可以数出来的部分，逐条数出来。
 *
 * 检测器是预置规则的内置能力；哪些检测器参与判定，由该项目启用的规则决定。
 * 自定义规则没有内置检测器，只能走审校页的人工证据，不会在这里冒充通过。
 * 门禁只报「哪一条没过、差多少」，永远不替作者写句子——这是本应用的底线。
 */

import { DEFAULT_RULES } from '@/lib/standard/default-rules';
import type { EditorialRule } from '@/lib/standard/rules';
import { isAutoDrive, type DriveLevel } from '@/lib/agent/types';

export type GateLevel = 'pass' | 'fail' | 'warn';

export type GateItem = {
  key: string;
  label: string;
  /** 实测值，例如「942 / 1100 字」 */
  detail: string;
  level: GateLevel;
  /** 对应哪一条启用规则；自定义规则不会生成机械检测器 */
  ruleId: string;
  /** 该怎么改：只指方向，不给句子 */
  hint: string;
};

export type AiClangHit = {
  kind: string;
  text: string;
  index: number;
};

export type GateReport = {
  items: GateItem[];
  passCount: number;
  failCount: number;
  total: number;
  hanCount: number;
  claimHan: number;
  headings: string[];
  aiClang: AiClangHit[];
  /** 全部通过（不含 warn） */
  ready: boolean;
};

const HAN_RE = /[\u4e00-\u9fa5]/g;

/** 数汉字，不含标点、数字、空格。 */
export function countHan(text: string): number {
  return (text.match(HAN_RE) ?? []).length;
}

/** 把正文切成段落（空行或单换行都算）。 */
export function splitParagraphs(text: string): string[] {
  return text
    .split(/\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !p.startsWith('#'));
}

/** 取出所有二级标题的标题文字。 */
export function findHeadings(body: string): string[] {
  const out: string[] = [];
  const re = /^##\s+(.+?)\s*$/gm;
  let m = re.exec(body);
  while (m) {
    const heading = m[1];
    if (heading) out.push(heading.trim());
    m = re.exec(body);
  }
  return out;
}

/** AI 腔 8 类信号。被中文引号「」包住的当反例引用，不算违规。 */
const AI_CLANG_RULES: { kind: string; re: RegExp }[] = [
  { kind: '不是X而是Y', re: /不是[^。！？；]{1,24}而是/g },
  { kind: '不仅仅是X更是Y', re: /不仅(?:仅)?是[^。！？]{1,24}更是/g },
  { kind: '与其X不如Y', re: /与其[^。！？]{1,24}不如/g },
  {
    kind: '意义拔高词',
    re: /至关重要|赋能|彰显|里程碑式|深远影响|扮演着关键角色|不可或缺/g,
  },
  {
    kind: '开场收尾脚手架',
    re: /在这个信息爆炸的时代|值得注意的是|综上所述|总而言之|在当今[^。]{0,8}时代|随着[^。]{0,12}的发展/g,
  },
  { kind: '无来源归因', re: /研究表明|专家认为|业界普遍|众所周知|有数据显示|据统计/g },
  { kind: '整齐三项排比', re: /第一，[^。]{2,30}第二，[^。]{2,30}第三，/g },
  { kind: '感叹号', re: /[!！]/g },
];

/** 去掉「」里的引用文本，避免把作者引用的反例判成违规。 */
function stripQuoted(text: string): string {
  return text.replace(/「[^」]*」/g, '');
}

/** 扫描 AI 腔，返回命中位置，便于编辑器高亮。 */
export function scanAiClang(text: string): AiClangHit[] {
  const hits: AiClangHit[] = [];
  for (const rule of AI_CLANG_RULES) {
    const cleaned = stripQuoted(text);
    const re = new RegExp(rule.re.source, 'g');
    let m = re.exec(cleaned);
    while (m) {
      hits.push({ kind: rule.kind, text: m[0], index: m.index });
      m = re.exec(cleaned);
    }
  }
  return hits;
}

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u;
const PLACEHOLDER_RE = /TODO|待补|待定|占位|XXX|xxx/;
const CAUSAL_RE = /因为|原因在于|这意味着|所以|因此|导致|之所以|由此|才会/g;
const BOUNDARY_RE = /失效|不成立|不适用|边界|例外|什么时候不|会失灵/g;
const MISCONCEPTION_RE = /误区|反例|常见误|错在|误判|反直觉/g;
const EMPTY_HEADING_RE = /^(概念|方法|概述|总结|引言|背景|应用|特点|定义|意义|什么是|介绍)$/;
const QUESTION_HEADING_RE = /^(什么是|为什么|怎么办|如何)/;

function pass(key: string, label: string, detail: string, ruleId: string, hint: string): GateItem {
  return { key, label, detail, level: 'pass', ruleId, hint };
}

function fail(key: string, label: string, detail: string, ruleId: string, hint: string): GateItem {
  return { key, label, detail, level: 'fail', ruleId, hint };
}

function warn(key: string, label: string, detail: string, ruleId: string, hint: string): GateItem {
  return { key, label, detail, level: 'warn', ruleId, hint };
}

export type ChapterInput = {
  claim: string;
  body: string;
  /** 是否第 1 章：第 1 章必须原样写出「这本书反复只用「X」框架：」 */
  isFirstChapter?: boolean;
  /** 全书框架名，用于第 1 章框架句逐字校验 */
  frameworkName?: string;
  /**
   * 驾驶等级。不传时为旧行为（AI 腔/禁用符号逐字硬拦截、框架句逐字）。
   * L3/L4 自动挡下：AI 腔与禁用符号降为警示、框架句改为「部件出现即可」。
   * 这是驾驶分级的确定性底座，默认路径零变化，保证既有回归语义不变。
   */
  driveLevel?: DriveLevel;
  /** 框架部件：自动挡下框架句改判「至少一个部件出现在正文」时要用到 */
  frameworkParts?: string[];
};

/**
 * 跑完一章的全部门禁。
 * 判定顺序与知一编辑部一致：先要点，再结构，再字数，再因果/边界/误区，最后语言。
 */
export function checkChapter(input: ChapterInput, rules: EditorialRule[] = DEFAULT_RULES): GateReport {
  const enabledIds = new Set(rules.map((r) => r.id));
  const claim = input.claim.trim();
  const body = input.body;
  const items: GateItem[] = [];
  /** 自动挡（L3/L4）才放宽硬拦截；默认与 L0–L2 完全维持旧判定。 */
  const auto = isAutoDrive(input.driveLevel);

  // 1. 本章要点 30–60 汉字
  const claimHan = countHan(claim);
  if (claim.length === 0) {
    items.push(fail('claim-length', '本章要点', '还没写', 'claim', '用 30–60 字写一句能被反驳的结论。'));
  } else if (claimHan < 30) {
    items.push(
      fail('claim-length', '本章要点', `${claimHan} 字，少于 30`, 'claim', '补到 30 字以上：缺的通常是条件或结果。'),
    );
  } else if (claimHan > 60) {
    items.push(
      fail('claim-length', '本章要点', `${claimHan} 字，超过 60`, 'claim', '砍到 60 字以内：只留一个判断。'),
    );
  } else {
    items.push(pass('claim-length', '本章要点', `${claimHan} 字`, 'claim', ''));
  }

  // 2. 二级标题 ≥3 且末节为「本章小结」
  const headings = findHeadings(body);
  if (headings.length < 3) {
    items.push(
      fail('headings', '小节数量', `${headings.length} 个，需要 ≥3`, 'structure', '这一章分几段推进？每段给一个含信息的小标题。'),
    );
  } else {
    items.push(pass('headings', '小节数量', `${headings.length} 个`, 'structure', ''));
  }
  const last = headings.length > 0 ? headings[headings.length - 1] : '';
  if (last === '本章小结') {
    items.push(pass('summary', '末节小结', '## 本章小结', 'structure', ''));
  } else {
    items.push(
      fail('summary', '末节小结', last ? `末节是「${last}」` : '还没有小节', 'structure', '最后一节的标题必须逐字写成「本章小结」。'),
    );
  }
  const emptyHeadings = headings.filter((h) => EMPTY_HEADING_RE.test(h));
  if (emptyHeadings.length > 0) {
    items.push(
      fail('empty-heading', '空标题', emptyHeadings.join('、'), 'claim', '把空标题换成能读出信息的具体说法。'),
    );
  } else {
    items.push(pass('empty-heading', '空标题', '无', 'claim', ''));
  }
  const questionHeadings = headings.filter((h) => QUESTION_HEADING_RE.test(h));
  if (questionHeadings.length > 0) {
    items.push(
      fail('question-heading', '疑问式标题', questionHeadings.join('、'), 'claim', '标题给结论，不要提问。'),
    );
  } else {
    items.push(pass('question-heading', '疑问式标题', '无', 'claim', ''));
  }

  // 3. 正文 ≥1100 汉字
  const hanCount = countHan(body);
  if (hanCount >= 1100) {
    items.push(pass('body-length', '正文字数', `${hanCount} 字`, 'structure', ''));
  } else {
    items.push(
      fail('body-length', '正文字数', `${hanCount} / 1100 字`, 'structure', `还差 ${1100 - hanCount} 字，补机制或案例，不要注水。`),
    );
  }

  // 4. 因果词 ≥2
  const causal = body.match(CAUSAL_RE)?.length ?? 0;
  if (causal >= 2) {
    items.push(pass('causal', '因果链', `${causal} 处`, 'mechanism', ''));
  } else {
    items.push(
      fail('causal', '因果链', `${causal} 处，需要 ≥2`, 'mechanism', '每个主张后面补一句「因为……所以……」。'),
    );
  }

  // 5. 失效条件 ≥1
  const boundary = body.match(BOUNDARY_RE)?.length ?? 0;
  if (boundary >= 1) {
    items.push(pass('boundary', '失效条件', `${boundary} 处`, 'boundary', ''));
  } else {
    items.push(
      fail('boundary', '失效条件', '没有', 'boundary', '写清这套做法在什么条件下不成立。'),
    );
  }

  // 6. 误区或反例 ≥1
  const misconception = body.match(MISCONCEPTION_RE)?.length ?? 0;
  if (misconception >= 1) {
    items.push(pass('misconception', '误区/反例', `${misconception} 处`, 'boundary', ''));
  } else {
    items.push(
      fail('misconception', '误区/反例', '没有', 'boundary', '写一个大多数人会犯的错，或一个反直觉的实例。'),
    );
  }

  // 7. 禁感叹号、emoji、占位符
  const hasBang = /[!！]/.test(body);
  const hasEmoji = EMOJI_RE.test(body);
  const hasPlaceholder = PLACEHOLDER_RE.test(body);
  const dirty = [hasBang ? '感叹号' : '', hasEmoji ? 'emoji' : '', hasPlaceholder ? '占位符' : '']
    .filter(Boolean)
    .join('、');
  if (dirty) {
    items.push(
      auto
        ? warn('dirty', '禁用符号', dirty, 'prose', '由作者或批判编辑裁决是否保留。')
        : fail('dirty', '禁用符号', dirty, 'prose', '删掉感叹号、emoji 与「待补」这类占位。'),
    );
  } else {
    items.push(pass('dirty', '禁用符号', '无', 'prose', ''));
  }

  // 8. AI 腔 8 类
  const aiClang = scanAiClang(body);
  if (aiClang.length === 0) {
    items.push(pass('ai-clang', 'AI 腔', '0 处', 'prose', ''));
  } else {
    const kinds = Array.from(new Set(aiClang.map((h) => h.kind)));
    items.push(
      auto
        ? warn('ai-clang', 'AI 腔', `${aiClang.length} 处：${kinds.join('、')}`, 'prose', '自动挡下仅提示，由作者/批判编辑裁决。')
        : fail('ai-clang', 'AI 腔', `${aiClang.length} 处：${kinds.join('、')}`, 'prose', '换成一个具体的人、时间、数字或动作。'),
    );
  }

  // 9. 第 1 章的框架句：自动挡下改为「部件出现即可」，其余逐字
  if (input.isFirstChapter) {
    const name = input.frameworkName?.trim() ?? '';
    const sentence = `这本书反复只用「${name}」框架：`;
    const parts = (input.frameworkParts ?? []).map((p) => p.trim()).filter(Boolean);
    const partHit = parts.length > 0 && parts.some((p) => body.includes(p));
    if (auto && partHit) {
      items.push(pass('framework-sentence', '框架句', '部件已出现', 'framework', ''));
    } else if (name && body.includes(sentence)) {
      items.push(pass('framework-sentence', '框架句', '逐字命中', 'framework', ''));
    } else {
      items.push(
        fail(
          'framework-sentence',
          '框架句',
          name ? '没找到逐字写法' : '还没定框架名',
          'framework',
          name
            ? auto
              ? `自动挡下写清框架部件即可：${parts.join('、') || name}`
              : `第 1 章原样写一句：${sentence}`
            : '先回立项页把框架名定下来（3–5 字）。',
        ),
      );
    }
  }

  // 10. 超长句（只提醒，不判失败）
  const longSentences = body
    .split(/[。！？\n]/)
    .map((s) => s.trim())
    .filter((s) => countHan(s) > 80);
  if (longSentences.length > 0) {
    items.push(
      warn('long-sentence', '超长句', `${longSentences.length} 句超过 80 字`, 'prose', '挑最长的一句，砍到 40 字以内试试。'),
    );
  }

  // 关闭的规则不参与判定：不显示、不计数，也不影响 ready。
  const activeItems = items.filter((item) => enabledIds.has(item.ruleId));
  const passCount = activeItems.filter((i) => i.level === 'pass').length;
  const failCount = activeItems.filter((i) => i.level === 'fail').length;

  return {
    items: activeItems,
    passCount,
    failCount,
    total: activeItems.length,
    hanCount,
    claimHan,
    headings,
    aiClang,
    // 没有启用规则时不能报「全过」：无从判定就是没过。
    ready: activeItems.length > 0 && failCount === 0,
  };
}

/** 机械红线的公开说明（标准页与门禁面板共用同一份）。 */
export const MECHANICAL_GATES: { label: string; threshold: string; ruleId: string }[] = [
  { label: '本章要点', threshold: '30–60 个汉字', ruleId: 'claim' },
  { label: '小节数量', threshold: '≥3 个二级标题', ruleId: 'structure' },
  { label: '末节标题', threshold: '逐字为「本章小结」', ruleId: 'structure' },
  { label: '正文字数', threshold: '≥1100 个汉字', ruleId: 'structure' },
  { label: '因果链', threshold: '≥2 处因果词', ruleId: 'mechanism' },
  { label: '失效条件', threshold: '≥1 处', ruleId: 'boundary' },
  { label: '误区或反例', threshold: '≥1 处', ruleId: 'boundary' },
  { label: 'AI 腔与符号', threshold: '0 处；禁感叹号、emoji、占位', ruleId: 'prose' },
  { label: '框架句', threshold: '第 1 章逐字写出', ruleId: 'framework' },
];

/** 把门禁结果压成一句人话，给工作台和教练面板用。 */
export function gateSummary(report: GateReport): string {
  if (report.total === 0) return '没有启用规则，先去规则页选几条。';
  if (report.failCount === 0) return '机械门禁全过';
  const first = report.items.find((i) => i.level === 'fail');
  return first ? `${report.failCount} 项没过，先看「${first.label}」` : `${report.failCount} 项没过`;
}
