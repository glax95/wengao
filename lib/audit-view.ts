/**
 * UX-5 审校呈现层纯函数（不连库、不调模型、不写数据）。
 *
 * 职责：把 auditBook 给出的 StandardAuditItem + 规则 + 章节，翻译成作者能读懂的
 * 「编辑意见」六段视图；把证据里的「第 N 章」定位到具体章节。
 *
 * 纪律：
 * - 判定仍由 auditBook 负责，这里只解释、不翻案、不改 pass。
 * - 定位失败如实返回 null，界面写「未定位到具体章节」，不模糊匹配、不编造位置。
 * - 依据类型只按规则的稳定 id / 来源前缀判断，不给总分。
 */

import { DEFAULT_RULE_IDS } from '@/lib/standard/rules';
import { BOOK_RULE_ID_PREFIX } from '@/lib/standard/book-rules';
import type { EditorialRule, StandardAuditItem } from '@/lib/standard/rules';

/** 审校页传入的最简章节形状：只需要 idx / id / title。 */
export type LocatableChapter = { id: string; idx: number; title: string };

export type AuditLocation = { chapterId: string; label: string };

export type BasisKind = 'mechanical' | 'author' | 'editorial';

export type EditorialIssue = {
  id: string;
  pass: boolean;
  /** 六段之一：问题位置（可能是 null） */
  location: AuditLocation | null;
  problem: string;
  why: string;
  basis: string;
  basisKind: BasisKind;
  basisLabel: string;
  suggestions: string[];
  name: string;
  origin: string;
};

/** 核心规则按稳定 id 判定，与 applySignatures 的口径同源。 */
export function isCoreRule(id: string): boolean {
  return DEFAULT_RULE_IDS.includes(id);
}

/** 依据类型：核心=机械检测；书中/自定义=作者人工证据；未知规则=编辑建议。 */
export function basisKindOf(rule: EditorialRule | undefined): BasisKind {
  if (!rule) return 'editorial';
  if (isCoreRule(rule.id)) return 'mechanical';
  // 书中规则（id 前缀 book-）与自定义规则都没有机械检测器，
  // 只认作者在审校页写下的证据，统一归「人工证据」。
  // 注意 book- 是 id 前缀，不是 origin 前缀（origin 是书名）。
  return 'author';
}

export const BASIS_LABELS: Record<BasisKind, string> = {
  mechanical: '出版硬标准 · 机械检测',
  author: '人工证据 · 你亲自写的判定',
  editorial: '编辑建议 · 无规则依据',
};

/** 规则档位中文名：预置 / 书中 / 自定义，供编辑意见卡右上角展示。 */
export function ruleTierOf(rule: EditorialRule): string {
  if (isCoreRule(rule.id)) return '预置';
  if (rule.id.startsWith(BOOK_RULE_ID_PREFIX)) return '书中';
  return '自定义';
}

/**
 * 从证据文本里抽「第 N 章」，用 idx 匹配到具体章节。
 * 无章号、无匹配、重复章号都返回 null —— 宁可说没定位到，也不乱指一章。
 */
export function locateAuditEvidence(
  evidence: string,
  chapters: LocatableChapter[],
): AuditLocation | null {
  const match = evidence.match(/第\s*(\d+)\s*章/u);
  if (!match) return null;
  const idx = Number(match[1]);
  const found = chapters.filter((c) => c.idx === idx);
  if (found.length !== 1) return null;
  const chapter = found[0];
  if (!chapter) return null;
  const label = chapter.title
    ? `第 ${chapter.idx} 章「${chapter.title}」`
    : `第 ${chapter.idx} 章`;
  return { chapterId: chapter.id, label };
}

/**
 * 把一条审校项翻译成六段编辑意见视图。
 * 不修改 item.pass，不补造依据；缺什么就如实写缺什么。
 */
export function toEditorialIssue(
  item: StandardAuditItem,
  rule: EditorialRule | undefined,
  chapters: LocatableChapter[],
): EditorialIssue {
  const kind = basisKindOf(rule);
  return {
    id: item.id,
    pass: item.pass,
    location: locateAuditEvidence(item.evidence, chapters),
    problem: item.evidence,
    why: rule?.rule ?? '这条规则没有说明「要求」，请回到规则页补齐。',
    basis: rule?.check ?? '这条规则没有填写「怎么验」，不能当成客观依据。',
    basisKind: kind,
    basisLabel: BASIS_LABELS[kind],
    suggestions: rule?.ask ?? [],
    name: rule?.name ?? item.id,
    origin: rule?.origin ?? '未知来源',
  };
}
