/**
 * P12.3 选题发现引擎（确定性版）：只从真实知识命中与既有作品生成候选，
 * 每条带可验证来源；不存在足够资料时明确说资料不足，绝不编造「你多次提到」。
 * 模型版本作为可选增强，结果同样必须过来源与重复闸门。
 */
import type { PersonalKnowledgeHit } from '@/lib/repo/personal-knowledge';

export type DiscoverySourceRef = {
  kind: 'idea' | 'relation' | 'knowledge' | 'work' | 'topic';
  id: string;
  version: string | null;
  sourceRef: string;
  label: string;
  confirmed: boolean;
};

export type TopicSuggestion = {
  id: string;
  title: string;
  why: string;
  angle: string;
  sources: DiscoverySourceRef[];
  evidenceBase: string[];
  evidenceGaps: string[];
  suggestedProfiles: { contentForms: string[]; purposes: string[]; channels: string[] };
  /** confirmed=作者已表达/确认；inferred=AI 从资料推断；hypothesis=待研究假设。 */
  claims: { text: string; kind: 'confirmed' | 'inferred' | 'hypothesis' }[];
  duplicateOf?: string;
};

export type DiscoveryInput = {
  hits: PersonalKnowledgeHit[];
  existingTopics: { id: string; title: string; rawInput: string; dedupeHash: string }[];
  works: { id: string; title: string }[];
  focus?: string;
  limit?: number;
};

export type DiscoveryResult = {
  insufficient: boolean;
  reason: string;
  suggestions: TopicSuggestion[];
  skippedDuplicates: number;
};

function short(text: string, n = 80): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > n ? `${clean.slice(0, n)}…` : clean;
}

function sourceOf(hit: PersonalKnowledgeHit): DiscoverySourceRef {
  return {
    kind: hit.kind,
    id: hit.id,
    version: hit.version,
    sourceRef: hit.sourceRef,
    label: short(hit.title || hit.content, 60),
    confirmed: hit.confirmed,
  };
}

/** 同一内容的核心问题相同才算重复候选；只提示不删除。 */
function nearDuplicate(
  title: string,
  existing: DiscoveryInput['existingTopics'],
): string | undefined {
  const key = title.replace(/[\s\p{P}\p{S}]+/gu, '');
  return existing.find((t) => {
    const candidate = (t.title || t.rawInput).replace(/[\s\p{P}\p{S}]+/gu, '');
    if (!key || !candidate) return false;
    const shorter = key.length < candidate.length ? key : candidate;
    const longer = key.length < candidate.length ? candidate : key;
    return longer.includes(shorter) && shorter.length >= 6;
  })?.id;
}

/**
 * 确定性发现：按命中来源聚类出候选。
 * 每条候选的 why 只陈述可验证事实（命中数量、来源标题、作者已确认状态）；
 * evidenceGaps 用问句表述，不写成事实。
 */
export function discoverTopics(input: DiscoveryInput): DiscoveryResult {
  const hits = input.hits.filter((h) => h.content.trim() || h.title.trim());
  const limit = Math.max(1, Math.min(10, input.limit ?? 5));
  if (hits.length === 0) {
    return {
      insufficient: true,
      reason: '没有找到可用的个人知识或历史作品资料。请先记录一些想法或思想卡；这里不会凭空生成「基于你的知识」的选题。',
      suggestions: [],
      skippedDuplicates: 0,
    };
  }

  // 按 projectId + 主题词聚合：同一批资料形成一条候选，避免几十条低质量标题。
  const groups = new Map<string, PersonalKnowledgeHit[]>();
  for (const hit of hits) {
    const key = input.focus?.trim()
      ? `${hit.projectId}:${input.focus.trim().slice(0, 12)}`
      : `${hit.projectId}:${hit.kind}`;
    const list = groups.get(key) ?? [];
    list.push(hit);
    groups.set(key, list);
  }

  const suggestions: TopicSuggestion[] = [];
  let skippedDuplicates = 0;
  for (const [key, group] of groups) {
    if (suggestions.length >= limit) break;
    const confirmedHits = group.filter((h) => h.confirmed);
    const top = [...group].sort((a, b) => b.score - a.score)[0] ?? group[0]!;
    const anchor = top.title || short(top.content, 40);
    const title = `${anchor}：还有哪些没说清楚？`;
    const duplicateOf = nearDuplicate(title, input.existingTopics);
    if (duplicateOf) {
      skippedDuplicates += 1;
      suggestions.push({
        id: `dup-${key}`,
        title,
        why: '与选题库中已有条目高度接近，仅作提示，不会自动合并。',
        angle: '',
        sources: group.slice(0, 5).map(sourceOf),
        evidenceBase: confirmedHits.slice(0, 3).map((h) => `作者已确认：${short(h.content, 60)}`),
        evidenceGaps: ['这个主题与已有选题的核心问题是否真的不同？'],
        suggestedProfiles: { contentForms: [], purposes: [], channels: [] },
        claims: [],
        duplicateOf,
      });
      continue;
    }

    suggestions.push({
      id: `sug-${key}`,
      title,
      why: `在你的资料中找到 ${group.length} 条相关记录（来源：${group.slice(0, 3).map((h) => short(h.title || h.sourceRef, 30)).join('、')}）。`,
      angle: confirmedHits.length > 0
        ? `已有 ${confirmedHits.length} 条你确认过的想法，可以从「你为什么这样判断」切入。`
        : '这些资料尚未经你确认；建议先把你自己的判断补上，再决定是否值得写。',
      sources: group.slice(0, 8).map(sourceOf),
      evidenceBase: confirmedHits.slice(0, 3).map((h) => `作者已确认：${short(h.content, 70)}`),
      evidenceGaps: [
        '这个判断背后的原因是什么？',
        '有没有反例或你可能看错的地方？',
      ],
      suggestedProfiles: { contentForms: [], purposes: [], channels: [] },
      claims: [
        ...confirmedHits.slice(0, 2).map((h) => ({
          text: `你已确认：${short(h.content, 70)}`,
          kind: 'confirmed' as const,
        })),
        { text: '这些资料之间可能形成一个新的问题，但尚未经你确认。', kind: 'inferred' },
        { text: '缺少反例与证据，属于待研究假设，不是事实。', kind: 'hypothesis' },
      ],
    });
  }

  return { insufficient: false, reason: '', suggestions, skippedDuplicates };
}

/** 保存候选时校验：必须有来源引用；duplicate 或未确认资料不能自动成为正式选题。 */
export function canSaveSuggestion(suggestion: TopicSuggestion): { ok: true } | { ok: false; reason: string } {
  if (suggestion.sources.length === 0) return { ok: false, reason: '没有可验证来源的推荐不能保存为选题' };
  if (suggestion.duplicateOf) return { ok: false, reason: '这条与已有选题重复，请先确认差异' };
  return { ok: true };
}
