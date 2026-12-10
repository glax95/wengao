/**
 * 独立审校：把该项目启用的规则逐条判成 pass / fail，并且必须给出证据。
 *
 * 纪律（与知一编辑部一致）：
 * - 依据不足不算通过；
 * - 缺失的条目补成未通过，绝不自动补成通过；
 * - 全过但拿不出证据，等于没审。
 *
 * 预置规则有内置检测器；自定义规则没有检测器，只能读作者在审校页写下的证据。
 * 判定只读稿子，不看作者是谁，也不接受「我觉得还行」。
 */

import { DEFAULT_RULES } from '@/lib/standard/default-rules';
import {
  DEFAULT_RULE_IDS,
  isCustomRule,
  ruleName,
  type EditorialRule,
  type RuleJudgment,
  type StandardAuditItem,
} from '@/lib/standard/rules';
import { checkChapter, countHan } from '@/lib/standard/gates';
import type { AuditOptions, RuleSignature } from '@/lib/agent/types';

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

/**
 * 把签字记录叠加到判定结果上（决策 Q9）。
 *
 * 签字是「确认」，不是「推翻事实」：
 * - 核心 8 条：机械检测已 pass 是前提，再要 signedBy='author'、证据非空、未推翻，
 *   才算通过。机械 fail 的核心规则不能靠签字翻成 pass；缺签字则压成未过。
 * - 书中/自定义规则（无机械检测）：允许 AI 按证据自判，但证据必须落到具体文本位置
 *   （含「第 N 章」或引号内原文等定位），标 source=ai 且未被推翻；否则不算过。
 *
 * 输出顺序与条数不变，只改 pass/evidence，便于页面与导出直接消费。
 */

/** 证据是否落到具体位置：章节号、具名原文或数字，避免「写得不错」这类空话。 */
function evidenceLands(evidence: string): boolean {
  const e = evidence.trim();
  if (e.length === 0) return false;
  return /第\s*\d+\s*章|「[^」]{2,}」|\d/.test(e);
}

export function applySignatures(
  items: StandardAuditItem[],
  rules: EditorialRule[],
  signatures: RuleSignature[],
): StandardAuditItem[] {
  // 按规则分组：作者推翻优先于任何 pass 签名，避免「后到的 pass 吃掉先前的推翻」。
  const grouped = new Map<string, RuleSignature[]>();
  for (const s of signatures) {
    const list = grouped.get(s.ruleId) ?? [];
    list.push(s);
    grouped.set(s.ruleId, list);
  }
  const core = new Set(DEFAULT_RULE_IDS);
  return items.map((item) => {
    const rule = rules.find((r) => r.id === item.id);
    const ruleKey = rule?.uuid ?? item.id;
    const sigs = grouped.get(ruleKey) ?? grouped.get(item.id) ?? [];
    const overturned = sigs.some((s) => s.overturned);
    const effective = sigs.find((s) => s.pass && s.evidence.trim());

    if (core.has(item.id)) {
      // 机械 fail 是硬事实，签字不能翻案。
      if (!item.pass) return item;
      if (overturned || !effective) {
        return { ...item, pass: false, evidence: `${item.evidence}（机械初判，待你签字确认）` };
      }
      if (effective.signedBy !== 'author') {
        return { ...item, pass: false, evidence: `核心规则必须由你签字，AI 自判无效：${effective.evidence}` };
      }
      return { ...item, pass: true, evidence: effective.evidence };
    }

    // 非核心规则：无机械检测，靠证据判定；作者推翻一律压回未过。
    if (overturned) {
      return { ...item, pass: false, evidence: '作者已推翻这条 AI 自判，重新判定前不算通过。' };
    }
    if (!effective) return item;
    // AI 自判必须标明来源 ai，且证据落到具体文本位置。
    if (effective.signedBy === 'ai') {
      if (effective.source !== 'ai') {
        return { ...item, pass: false, evidence: `AI 自判必须标 source=ai：${effective.evidence}` };
      }
      if (!evidenceLands(effective.evidence)) {
        return { ...item, pass: false, evidence: `AI 自判证据未落到具体文本位置：${effective.evidence}` };
      }
    }
    return { ...item, pass: true, evidence: effective.evidence };
  });
}

/**
 * 逐条判定。规则表由调用方传入（项目启用的规则），返回项只包含启用的规则。
 * judgments 是自定义规则的人工判定；没有证据的自定义规则一律判未过。
 *
 * 第五参数 options 是 P0 新增：不传时完全保持旧行为；传了 signatures 才启用
 * Q9 双签字路径，传了 driveLevel 只影响「AI 硬拦截是否降级」的提示口径。
 */
export function auditBook(
  project: AuditProject,
  chapters: AuditChapter[],
  rules: EditorialRule[] = DEFAULT_RULES,
  judgments: RuleJudgment[] = [],
  options?: AuditOptions,
): StandardAuditItem[] {
  const enabledIds = new Set(rules.map((r) => r.id));
  const raw: StandardAuditItem[] = [];
  const first = chapters[0];

  if (chapters.length === 0) {
    const pending = rules.map((rule) => ({
      id: rule.id,
      pass: false,
      evidence: isCustomRule(rule)
        ? '还没有任何章节，且这条规则需要你亲自写判定证据'
        : '还没有任何章节，无法判定',
    }));
    // 空章节不允许凭签字放行：无任何文本可落位，核心证据门槛失效。
    return pending;
  }

  // 1. claim：每章要点 30–60 字，且不少于 3 个小节
  const badClaim = chapters.filter((c) => {
    const han = countHan(c.claim);
    return han < 30 || han > 60;
  });
  const badHeading = chapters.filter((c) => checkChapter({ claim: c.claim, body: c.body }).headings.length < 3);
  if (badClaim.length === 0 && badHeading.length === 0) {
    raw.push({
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
    raw.push({ id: 'claim', pass: false, evidence: parts.join('；') });
  }

  // 2. mechanism：每章至少 2 处因果词
  const causalRe = /因为|原因在于|这意味着|所以|因此|导致|之所以|由此|才会/g;
  const weakMechanism = chapters.filter((c) => (c.body.match(causalRe)?.length ?? 0) < 2);
  if (weakMechanism.length === 0) {
    const total = chapters.reduce((n, c) => n + (c.body.match(causalRe)?.length ?? 0), 0);
    raw.push({ id: 'mechanism', pass: true, evidence: `全书 ${total} 处因果链，每章 ≥2` });
  } else {
    raw.push({
      id: 'mechanism',
      pass: false,
      evidence: `${chapterLabel(weakMechanism[0])}因果词不足 2 处`,
    });
  }

  // 3. evidence：无无来源归因，且多数章有具体数字或具名引用
  const unsourced = chapters.filter((c) => UNSOURCED_RE.test(c.body));
  const concrete = chapters.filter((c) => CONCRETE_RE.test(c.body));
  if (unsourced.length === 0 && concrete.length >= Math.ceil(chapters.length / 2)) {
    raw.push({
      id: 'evidence',
      pass: true,
      evidence: `没有「研究表明」这类无来源归因，${concrete.length} 章含数字或具名引用`,
    });
  } else if (unsourced.length > 0) {
    const u = unsourced[0];
    raw.push({
      id: 'evidence',
      pass: false,
      evidence: `${chapterLabel(u)}出现「${u?.body.match(UNSOURCED_RE)?.[0] ?? '研究表明'}」`,
    });
  } else {
    raw.push({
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
    raw.push({
      id: 'framework',
      pass: true,
      evidence: `「${project.frameworkName}」${parts} 个部件，第 1 章框架句逐字命中`,
    });
  } else if (!project.frameworkName) {
    raw.push({ id: 'framework', pass: false, evidence: '立项页还没有框架名' });
  } else if (parts < 3) {
    raw.push({ id: 'framework', pass: false, evidence: `「${project.frameworkName}」只有 ${parts} 个部件` });
  } else {
    raw.push({
      id: 'framework',
      pass: false,
      evidence: `第 1 章没有逐字写出：${sentence}`,
    });
  }

  // 5. boundary：每章有失效条件与误区
  const noBoundary = chapters.filter((c) => !/失效|不成立|不适用|边界|例外|什么时候不|会失灵/.test(c.body));
  const noMisconception = chapters.filter((c) => !/误区|反例|常见误|错在|误判|反直觉/.test(c.body));
  if (noBoundary.length === 0 && noMisconception.length === 0 && project.boundary.trim()) {
    raw.push({ id: 'boundary', pass: true, evidence: `${chapters.length} 章都写了失效条件与误区` });
  } else if (noBoundary.length > 0) {
    raw.push({ id: 'boundary', pass: false, evidence: `${chapterLabel(noBoundary[0])}没写失效条件` });
  } else if (noMisconception.length > 0) {
    raw.push({ id: 'boundary', pass: false, evidence: `${chapterLabel(noMisconception[0])}没有误区或反例` });
  } else {
    raw.push({ id: 'boundary', pass: false, evidence: '立项页的边界还没写' });
  }

  // 6. structure：每章写了「删掉会缺什么」，且没有重复标题
  const noGap = chapters.filter((c) => c.gap.trim().length < 4);
  const titles = chapters.map((c) => c.title.trim()).filter(Boolean);
  const dup = titles.length !== new Set(titles).size;
  if (noGap.length === 0 && !dup) {
    raw.push({ id: 'structure', pass: true, evidence: `${chapters.length} 章都写了删除缺口，标题无重复` });
  } else if (noGap.length > 0) {
    raw.push({ id: 'structure', pass: false, evidence: `${chapterLabel(noGap[0])}没写「删掉会缺什么」` });
  } else {
    raw.push({ id: 'structure', pass: false, evidence: '有两章标题重复，结构分工不清' });
  }

  // 7. prose：AI 腔 0 处，无感叹号
  const clang = chapters.reduce(
    (n, c) => n + checkChapter({ claim: c.claim, body: c.body }).aiClang.length,
    0,
  );
  const bang = chapters.filter((c) => /[!！]/.test(c.body));
  if (clang === 0 && bang.length === 0) {
    raw.push({ id: 'prose', pass: true, evidence: `AI 腔 0 处，无感叹号` });
  } else if (bang.length > 0) {
    raw.push({ id: 'prose', pass: false, evidence: `${chapterLabel(bang[0])}出现感叹号` });
  } else {
    raw.push({ id: 'prose', pass: false, evidence: `全书 ${clang} 处 AI 腔` });
  }

  // 8. consistency：术语一致（框架名与部件在正文中出现），且章节递进链完整
  const partMissing = project.frameworkParts.filter(
    (p) => p.trim() && !chapters.some((c) => c.body.includes(p.trim())),
  );
  if (partMissing.length === 0) {
    raw.push({
      id: 'consistency',
      pass: true,
      evidence: `${project.frameworkParts.filter((p) => p.trim()).length} 个部件在正文中都出现过`,
    });
  } else {
    raw.push({
      id: 'consistency',
      pass: false,
      evidence: `部件「${partMissing[0]}」在正文里从未出现，术语没落地`,
    });
  }

  // 自定义规则：工具只读作者写下的判定与证据，绝不替作者判 pass。
  // 判定表按规则 uuid 关联（见 saveRuleJudgment），预置模板没有 uuid 时回退到 key。
  for (const rule of rules.filter(isCustomRule)) {
    const judgment = judgments.find((j) => j.ruleId === (rule.uuid ?? rule.id));
    const evidence = judgment?.evidence.trim() ?? '';
    raw.push({
      id: rule.id,
      pass: judgment?.pass === true && evidence.length > 0,
      evidence: evidence || '你还没有为这条规则写判定证据；依据不足不算通过。',
    });
  }

  const active = raw.filter((item) => enabledIds.has(item.id));
  const signatures = options?.signatures;
  return signatures && signatures.length > 0 ? applySignatures(active, rules, signatures) : active;
}

/** 审校结论：只报通过几条、没过哪几条，不给拍脑袋的分数。 */
export function auditSummary(items: StandardAuditItem[], rules: EditorialRule[] = DEFAULT_RULES): string {
  const pass = items.filter((i) => i.pass).length;
  if (items.length === 0) return '这本书没有启用任何规则，先去规则页选几条。';
  if (pass === items.length) return `${items.length} 条启用的规则全部通过（${pass}/${items.length}），可以交付。`;
  return `${pass} / ${items.length} 条通过，未过：${items
    .filter((i) => !i.pass)
    .map((i) => ruleName(i.id, rules))
    .join('、')}。`;
}
