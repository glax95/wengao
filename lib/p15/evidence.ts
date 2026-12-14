import 'server-only';
import { and, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  dailyEntries,
  ideaCards,
  knowledgeSources,
  p15TopicCandidates,
  thoughtInsights,
  topics,
  writingOutputs,
} from '@/lib/db/schema';
import type { P15EvidenceRef } from '@/lib/db/schema';
import { entryTextHashOf, sourceFingerprintOf } from '@/lib/p13/idempotency';

/**
 * P15 来源引用校验（§28.2）：引用必须指向当前 owner 名下真实、未软删、状态有效的对象。
 * 不能只保存无法验证的自由文本 id。返回逐条校验结果，失效来源标记而不是静默丢弃。
 */

export type VerifiedEvidence = P15EvidenceRef & {
  /** 原文片段（用于 evidenceExcerpts，逐字来自来源，不改写） */
  text: string;
  /** 内容 Hash，进入来源指纹 */
  textHash: string;
};

export type EvidenceCheck = {
  ref: P15EvidenceRef;
  ok: boolean;
  reason: string;
  verified: VerifiedEvidence | null;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

/** 逐类校验单个来源：owner 归属 + 活动状态；返回原文与内容 Hash。 */
async function verifyOne(ownerId: string, ref: P15EvidenceRef): Promise<EvidenceCheck> {
  const base = { ref, ok: false, reason: '', verified: null };
  if (!ref || !isUuid(ref.id)) return { ...base, reason: '来源 id 不是合法 UUID' };
  if (ref.type === 'daily_entry') {
    const [row] = await db.select({
      text: dailyEntries.currentText,
      deletedAt: dailyEntries.deletedAt,
    }).from(dailyEntries).where(and(eq(dailyEntries.id, ref.id), eq(dailyEntries.ownerId, ownerId))).limit(1);
    if (!row) return { ...base, reason: '记录不存在或不属于当前作者' };
    if (row.deletedAt) return { ...base, reason: '记录已软删除，来源失效' };
    const text = row.text ?? '';
    return { ...base, ok: true, verified: { ...ref, text, textHash: entryTextHashOf(text) } };
  }
  if (ref.type === 'idea_card') {
    const [row] = await db.select({
      content: ideaCards.content,
      status: ideaCards.status,
      ownerId: ideaCards.ownerId,
    }).from(ideaCards).where(and(eq(ideaCards.id, ref.id), eq(ideaCards.ownerId, ownerId))).limit(1);
    if (!row) return { ...base, reason: '思想卡不存在或不属于当前作者' };
    if (row.status === 'excluded') return { ...base, reason: '思想卡已被作者排除，来源失效' };
    const text = row.content ?? '';
    return { ...base, ok: true, verified: { ...ref, text, textHash: entryTextHashOf(text) } };
  }
  if (ref.type === 'topic') {
    const [row] = await db.select({
      rawInput: topics.rawInput,
      title: topics.title,
      archivedAt: topics.archivedAt,
    }).from(topics).where(and(eq(topics.id, ref.id), eq(topics.ownerId, ownerId))).limit(1);
    if (!row) return { ...base, reason: '选题不存在或不属于当前作者' };
    if (row.archivedAt) return { ...base, reason: '选题已归档，来源失效' };
    const text = `${row.title ?? ''}\n${row.rawInput ?? ''}`.trim();
    return { ...base, ok: true, verified: { ...ref, text, textHash: entryTextHashOf(text) } };
  }
  if (ref.type === 'writing_output') {
    const [row] = await db.select({
      title: writingOutputs.title,
      ownerId: writingOutputs.ownerId,
    }).from(writingOutputs).where(and(eq(writingOutputs.id, ref.id), eq(writingOutputs.ownerId, ownerId))).limit(1);
    if (!row) return { ...base, reason: '作品不存在或不属于当前作者' };
    const text = row.title ?? '';
    return { ...base, ok: true, verified: { ...ref, text, textHash: entryTextHashOf(text) } };
  }
  if (ref.type === 'knowledge_source') {
    const [row] = await db.select({
      content: knowledgeSources.content,
      enabled: knowledgeSources.enabled,
    }).from(knowledgeSources).where(and(eq(knowledgeSources.id, ref.id), eq(knowledgeSources.ownerId, ownerId))).limit(1);
    if (!row) return { ...base, reason: '知识资料不存在或不属于当前作者' };
    if (!row.enabled) return { ...base, reason: '知识资料已停用，来源失效' };
    const text = row.content ?? '';
    return { ...base, ok: true, verified: { ...ref, text, textHash: entryTextHashOf(text) } };
  }
  return { ...base, reason: `未知来源类型：${String(ref.type)}` };
}

/** 批量校验来源：去重（type+id）、逐条记录失效原因；只要有一条有效即可继续生成。 */
export async function verifyEvidence(ownerId: string, refs: P15EvidenceRef[]): Promise<{
  valid: VerifiedEvidence[];
  invalid: EvidenceCheck[];
  checks: EvidenceCheck[];
}> {
  const seen = new Set<string>();
  const unique = refs.filter((r) => {
    const key = `${r.type}:${r.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const checks: EvidenceCheck[] = [];
  for (const ref of unique.slice(0, 40)) checks.push(await verifyOne(ownerId, ref));
  return {
    valid: checks.flatMap((c) => (c.ok && c.verified ? [c.verified] : [])),
    invalid: checks.filter((c) => !c.ok),
    checks,
  };
}

/** 来源指纹：与 P13.8 周回顾同构，来源于真实 id + 内容 hash，顺序无关。 */
export function evidenceFingerprint(verified: VerifiedEvidence[]): string {
  return sourceFingerprintOf(verified.map((v) => ({ id: `${v.type}:${v.id}`, textHash: v.textHash })));
}

/**
 * 摘录忠实度：每条 evidenceExcerpt 必须逐字出现在对应来源原文里。
 * 这是「引用片段准确率」的硬闸门，不靠 Prompt 自觉。
 */
export function excerptsAreFaithful(excerpts: string[], verified: VerifiedEvidence[]): boolean {
  if (excerpts.length === 0) return true;
  return excerpts.every((excerpt) =>
    typeof excerpt === 'string' &&
    excerpt.trim().length > 0 &&
    verified.some((v) => v.text.includes(excerpt.trim())),
  );
}

/** 校验候选来源是否都在本次返回的白名单内（防模型编造 id）。 */
export function refsWithinWhitelist(refs: P15EvidenceRef[], verified: VerifiedEvidence[]): boolean {
  const allowed = new Set(verified.map((v) => `${v.type}:${v.id}`));
  return refs.length > 0 && refs.every((r) => allowed.has(`${r.type}:${r.id}`));
}

/** 读取单条洞察的来源详情（§24.6）：只返回当前 owner 的洞察，逐条标注入库时与当前状态。 */
export async function getInsightSources(ownerId: string, insightId: string): Promise<{
  insight: { id: string; title: string; insightType: string; authorStatus: string } | null;
  sources: Array<{ type: string; id: string; excerpt: string; state: 'valid' | 'invalid'; reason: string; text: string }>;
}> {
  if (!isUuid(insightId)) return { insight: null, sources: [] };
  const [row] = await db.select({
    id: thoughtInsights.id,
    title: thoughtInsights.title,
    insightType: thoughtInsights.insightType,
    authorStatus: thoughtInsights.authorStatus,
    evidenceRefs: thoughtInsights.evidenceRefs,
    evidenceExcerpts: thoughtInsights.evidenceExcerpts,
  }).from(thoughtInsights).where(and(eq(thoughtInsights.id, insightId), eq(thoughtInsights.ownerId, ownerId))).limit(1);
  if (!row) return { insight: null, sources: [] };
  const checks = await verifyEvidence(ownerId, row.evidenceRefs ?? []);
  const byKey = new Map(checks.checks.map((c) => [`${c.ref.type}:${c.ref.id}`, c]));
  const excerpts = row.evidenceExcerpts ?? [];
  const sources = (row.evidenceRefs ?? []).map((ref, idx) => {
    const check = byKey.get(`${ref.type}:${ref.id}`);
    return {
      type: ref.type,
      id: ref.id,
      excerpt: excerpts[idx] ?? ref.excerpt ?? '',
      state: check?.ok ? 'valid' as const : 'invalid' as const,
      reason: check?.reason ?? '',
      text: check?.verified?.text ?? '',
    };
  });
  return {
    insight: { id: row.id, title: row.title, insightType: row.insightType, authorStatus: row.authorStatus },
    sources,
  };
}

/** 候选确认时校验来源候选本身存在（§26.5），防止把失效候选转成 Topic。 */
export async function candidateExists(ownerId: string, candidateId: string): Promise<boolean> {
  if (!isUuid(candidateId)) return false;
  const [row] = await db.select({ id: p15TopicCandidates.id })
    .from(p15TopicCandidates)
    .where(and(eq(p15TopicCandidates.id, candidateId), eq(p15TopicCandidates.ownerId, ownerId)))
    .limit(1);
  return Boolean(row);
}
