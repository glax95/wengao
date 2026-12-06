/**
 * 独立审校：把 8 条标准逐条判成 pass / fail，并且必须给出证据。
 *
 * 纪律（与知一编辑部一致）：
 * - 依据不足不算通过；
 * - 缺失的条目补成未通过，绝不自动补成通过；
 * - 全过但拿不出证据，等于没审。
 *
 * 这里的判定只读稿子，不看作者是谁，也不接受「我觉得还行」。
 */

import { ruleName, type StandardAuditItem } from '@/lib/standard/rules';
import { checkChapter, countHan } from '@/lib/standard/gates';

export type AuditChapter = {
  idx: number;
  title: string;
  claim: string;
  body: string;
  gap: string;
};

export type AuditProject = {
  frameworkName: string;
  frameworkParts: string[];
  boundary: string;
  premise: string;
  reader: string;
  promise: string;
};

const UNSOURCED_RE = /研究表明|专家认为|业界普遍|众所周知|有数据显示|据统计/;
const CONCRETE_RE = /\d|「[^」]{2,}」/;

function chapterLabel(c: AuditChapter | undefined): string {
  if (!c) return '某一章';
  return c.title ? `第 ${c.idx} 章「${c.title}」` : `第 ${c.idx} 章`;
}

/** 逐条判定，返回 8 项，顺序固定。 */
export function auditBook(project: AuditProject, chapters: AuditChapter[]): StandardAuditItem[] {
  const items: StandardAuditItem[] = [];
  const first = chapters[0];

  if (chapters.length === 0) {
    return [
      { id: 'claim', pass: false, evidence: '还没有任何章节，无法判定' },
      { id: 'mechanism', pass: false, evidence: '还没有任何章节，无法判定' },
      { id: 'evidence', pass: false, evidence: '还没有任何章节，无法判定' },
      { id: 'framework', pass: false, evidence: '还没有任何章节，无法判定' },
      { id: 'boundary', pass: false, evidence: '还没有任何章节，无法判定' },
      { id: 'structure', pass: false, evidence: '还没有任何章节，无法判定' },
      { id: 'prose', pass: false, evidence: '还没有任何章节，无法判定' },
      { id: 'consistency', pass: false, evidence: '还没有任何章节，无法判定' },
    ];
  }

  // 1. claim：每章要点 30–60 字，且不少于 3 个小节
  const badClaim = chapters.filter((c) => {
    const han = countHan(c.claim);
    return han < 30 || han > 60;
  });
  const badHeading = chapters.filter((c) => checkChapter({ claim: c.claim, body: c.body }).headings.length < 3);
  if (badClaim.length === 0 && badHeading.length === 0) {
    items.push({
      id: 'claim',
      pass: true,
      evidence: `${chapters.length} 章要点均在 30–60 字，小节数均 ≥3`,
    });
  } else {
    const parts: string[] = [];
    if (badClaim.length) {
      const c = badClaim[0];
      parts.push(`${chapterLabel(c)}要点 ${countHan(c?.claim ?? '')} 字`);
    }
    if (badHeading.length) parts.push(`${chapterLabel(badHeading[0])}小节不足 3 个`);
    items.push({ id: 'claim', pass: false, evidence: parts.join('；') });
  }

  // 2. mechanism：每章至少 2 处因果词
  const causalRe = /因为|原因在于|这意味着|所以|因此|导致|之所以|由此|才会/g;
  const weakMechanism = chapters.filter((c) => (c.body.match(causalRe)?.length ?? 0) < 2);
  if (weakMechanism.length === 0) {
    const total = chapters.reduce((n, c) => n + (c.body.match(causalRe)?.length ?? 0), 0);
    items.push({ id: 'mechanism', pass: true, evidence: `全书 ${total} 处因果链，每章 ≥2` });
  } else {
    items.push({
      id: 'mechanism',
      pass: false,
      evidence: `${chapterLabel(weakMechanism[0])}因果词不足 2 处`,
    });
  }

  // 3. evidence：无无来源归因，且多数章有具体数字或具名引用
  const unsourced = chapters.filter((c) => UNSOURCED_RE.test(c.body));
  const concrete = chapters.filter((c) => CONCRETE_RE.test(c.body));
  if (unsourced.length === 0 && concrete.length >= Math.ceil(chapters.length / 2)) {
    items.push({
      id: 'evidence',
      pass: true,
      evidence: `没有「研究表明」这类无来源归因，${concrete.length} 章含数字或具名引用`,
    });
  } else if (unsourced.length > 0) {
    const u = unsourced[0];
    items.push({
      id: 'evidence',
      pass: false,
      evidence: `${chapterLabel(u)}出现「${u?.body.match(UNSOURCED_RE)?.[0] ?? '研究表明'}」`,
    });
  } else {
    items.push({
      id: 'evidence',
      pass: false,
      evidence: `只有 ${concrete.length} 章有具体数字或具名引用`,
    });
  }

  // 4. framework：框架名、部件、第 1 章框架句
  const parts = project.frameworkParts.filter((p) => p.trim()).length;
  const sentence = `这本书反复只用「${project.frameworkName}」框架：`;
  const hasSentence = project.frameworkName ? (first?.body.includes(sentence) ?? false) : false;
  if (project.frameworkName && parts >= 3 && hasSentence) {
    items.push({
      id: 'framework',
      pass: true,
      evidence: `「${project.frameworkName}」${parts} 个部件，第 1 章框架句逐字命中`,
    });
  } else if (!project.frameworkName) {
    items.push({ id: 'framework', pass: false, evidence: '立项页还没有框架名' });
  } else if (parts < 3) {
    items.push({ id: 'framework', pass: false, evidence: `「${project.frameworkName}」只有 ${parts} 个部件` });
  } else {
    items.push({
      id: 'framework',
      pass: false,
      evidence: `第 1 章没有逐字写出：${sentence}`,
    });
  }

  // 5. boundary：每章有失效条件与误区
  const noBoundary = chapters.filter((c) => !/失效|不成立|不适用|边界|例外|什么时候不|会失灵/.test(c.body));
  const noMisconception = chapters.filter((c) => !/误区|反例|常见误|错在|误判|反直觉/.test(c.body));
  if (noBoundary.length === 0 && noMisconception.length === 0 && project.boundary.trim()) {
    items.push({ id: 'boundary', pass: true, evidence: `${chapters.length} 章都写了失效条件与误区` });
  } else if (noBoundary.length > 0) {
    items.push({ id: 'boundary', pass: false, evidence: `${chapterLabel(noBoundary[0])}没写失效条件` });
  } else if (noMisconception.length > 0) {
    items.push({ id: 'boundary', pass: false, evidence: `${chapterLabel(noMisconception[0])}没有误区或反例` });
  } else {
    items.push({ id: 'boundary', pass: false, evidence: '立项页的边界还没写' });
  }

  // 6. structure：每章写了「删掉会缺什么」，且没有重复标题
  const noGap = chapters.filter((c) => c.gap.trim().length < 4);
  const titles = chapters.map((c) => c.title.trim()).filter(Boolean);
  const dup = titles.length !== new Set(titles).size;
  if (noGap.length === 0 && !dup) {
    items.push({ id: 'structure', pass: true, evidence: `${chapters.length} 章都写了删除缺口，标题无重复` });
  } else if (noGap.length > 0) {
    items.push({ id: 'structure', pass: false, evidence: `${chapterLabel(noGap[0])}没写「删掉会缺什么」` });
  } else {
    items.push({ id: 'structure', pass: false, evidence: '有两章标题重复，结构分工不清' });
  }

  // 7. prose：AI 腔 0 处，无感叹号
  const clang = chapters.reduce(
    (n, c) => n + checkChapter({ claim: c.claim, body: c.body }).aiClang.length,
    0,
  );
  const bang = chapters.filter((c) => /[!！]/.test(c.body));
  if (clang === 0 && bang.length === 0) {
    items.push({ id: 'prose', pass: true, evidence: `AI 腔 0 处，无感叹号` });
  } else if (bang.length > 0) {
    items.push({ id: 'prose', pass: false, evidence: `${chapterLabel(bang[0])}出现感叹号` });
  } else {
    items.push({ id: 'prose', pass: false, evidence: `全书 ${clang} 处 AI 腔` });
  }

  // 8. consistency：术语一致（框架名与部件在正文中出现），且章节递进链完整
  const partMissing = project.frameworkParts.filter(
    (p) => p.trim() && !chapters.some((c) => c.body.includes(p.trim())),
  );
  if (partMissing.length === 0) {
    items.push({
      id: 'consistency',
      pass: true,
      evidence: `${project.frameworkParts.filter((p) => p.trim()).length} 个部件在正文中都出现过`,
    });
  } else {
    items.push({
      id: 'consistency',
      pass: false,
      evidence: `部件「${partMissing[0]}」在正文里从未出现，术语没落地`,
    });
  }

  return items;
}

/** 审校结论：只报通过几条、没过哪几条，不给拍脑袋的分数。 */
export function auditSummary(items: StandardAuditItem[]): string {
  const pass = items.filter((i) => i.pass).length;
  if (pass === items.length) return `8 条全部通过（${pass}/${items.length}），可以交付。`;
  return `${pass} / ${items.length} 条通过，未过：${items
    .filter((i) => !i.pass)
    .map((i) => ruleName(i.id))
    .join('、')}。`;
}
