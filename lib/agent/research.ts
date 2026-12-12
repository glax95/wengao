/**
 * 研究员检索层（P2）：确定性本地检索，不调用 LLM。
 *
 * 为什么不用模型：文档二要求「知识库为空就如实说、不伪造引用」，且规格 P2 验收
 * 「检索结果可溯源、来源标签不混、无知识库时不伪造」。确定性检索能逐条指回出处，
 * 模型没接入时也能工作，且命中逻辑可回归、不随模型漂移。
 *
 * 来源纪律：
 * - 个人知识库导入（paste/file）→ source=knowledge；外部连接登记（api）→ source=external。
 * - 每条命中带 sourceRef（知识源 id）与 supports（本轮要支撑的论点，取自作者查询原文）。
 * - 反证只从内容里显式标注的句子提取，没有就留空并如实说明，绝不编造。
 *
 * Q8：P2 只做粘贴/文件导入 + 最小 API 登记，不实际连外部服务实时拉取；
 * 检索读的是 addKnowledgeSource 时落库的 content。
 */

import 'server-only';
import { listKnowledgeSources, listIdeaCards, ownsProject } from '@/lib/repo/conversation';
import type { SourceKind } from '@/lib/agent/types';
import { wrapUntrustedData } from '@/lib/agent/untrusted';

export type ResearchHit = {
  /** 只允许 knowledge / external：检索命中的是资料，不是作者原话或 AI 生成 */
  source: Extract<SourceKind, 'knowledge' | 'external'>;
  /** 知识源 id，可指回出处 */
  sourceRef: string;
  sourceName: string;
  tag: string;
  content: string;
  /** 资料回显用的不可信边界块；content 原文保持不变，供落库与去重使用 */
  wrappedContent?: string | undefined;
  /** 本轮要支撑的论点，取自作者查询原文，不编造 */
  supports: string;
  /** 内容里显式标注的反证句；没有则空 */
  counter: string;
  score: number;
};

export type ResearchResult = {
  hits: ResearchHit[];
  /** 知识源数量（含未启用不计），供「知识库为空」判断 */
  sourceCount: number;
  /** 是否因无知识源/无命中而降级（诚实说明，不是失败） */
  empty: boolean;
};

/** 中文按 2-gram、英文数字按词提取查询 token；停用词剔除。 */
export function queryTokens(text: string): string[] {
  const stop = new Set(['的', '了', '和', '与', '把', '帮', '找', '查', '一下', '资料', '素材', '有没有', '知识库', '相关']);
  const raw = text.toLowerCase().match(/[\u4e00-\u9fa5]{2,}|[a-z0-9]{2,}/g) ?? [];
  const tokens = new Set<string>();
  for (const chunk of raw) {
    if (/^[a-z0-9]+$/.test(chunk)) {
      if (!stop.has(chunk)) tokens.add(chunk);
      continue;
    }
    if (stop.has(chunk)) continue;
    // 长中文串切成 2-gram，短串整段保留
    if (chunk.length <= 2) tokens.add(chunk);
    else for (let i = 0; i < chunk.length - 1; i += 1) tokens.add(chunk.slice(i, i + 2));
  }
  return [...tokens];
}

/** 切段：按空行/换行/句号分，保留有意义长度的片段。 */
export function splitPassages(content: string): string[] {
  const parts = content
    .split(/\n\s*\n|\n|[。！？!?]/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 8);
  // 「反证：」等显式标注的段落是上一条素材的反面，必须跟着主段走，否则检索命中
  // 主段时反证会丢失。只认显式标注，不认「但是/然而」这类自然语言转折——那是
  // 行文语气，不是作者标注的反证，误判等于替作者下结论。
  const merged: string[] = [];
  for (const part of parts) {
    if (/^(反证|反例|不适用)\s*[:：]/.test(part) && merged.length > 0) {
      merged[merged.length - 1] = `${merged[merged.length - 1]}。${part}`;
    } else {
      merged.push(part);
    }
  }
  return merged;
}

/** 从段落里抽显式标注的反证；没标注就没有，不编造。 */
function extractCounter(passage: string): string {
  // 只认作者显式标注的反证，取全部标注句（一段里可能有多条），不靠转折词猜。
  const marks = [...passage.matchAll(/(?:反证|反例|不适用)\s*[:：]\s*([^\n。；;]{6,120})/g)];
  return marks.map((m) => m[1]?.trim()).filter(Boolean).join('；');
}

function sourceKindFor(kind: string): ResearchHit['source'] {
  // api = 外部知识库连接登记；paste/file = 本地导入的个人知识库内容
  return kind === 'api' ? 'external' : 'knowledge';
}

/** 命中摘要的不可信包装：来源四项齐全才包装，原始 content 保持逐字不变。 */
function wrappedSummary(hit: {
  source: string;
  sourceRef: string;
  sourceName: string;
  content: string;
}): string | undefined {
  if (!hit.source || !hit.sourceRef || !hit.sourceName || !hit.content) return undefined;
  return wrapUntrustedData({ kind: hit.source, sourceRef: hit.sourceRef, content: hit.content });
}

/**
 * 按查询检索某项目的知识源。只读启用状态的知识源，且按 ownerId 归属隔离。
 */
export async function searchKnowledge(
  ownerId: string,
  projectId: string,
  query: string,
  options?: { limit?: number } | undefined,
): Promise<ResearchResult> {
  // 入口即归属校验：他人项目不返回任何检索结果（与其他仓储同一纪律）
  if (!(await ownsProject(ownerId, projectId))) {
    return { hits: [], sourceCount: 0, empty: true };
  }
  // 全局知识源（project_id 为空）与本项目知识源都能用
  const [allSources, cards] = await Promise.all([
    listKnowledgeSources(ownerId),
    listIdeaCards(ownerId, projectId),
  ]);
  const sources = allSources.filter(
    (s) => s.enabled && (!s.projectId || s.projectId === projectId),
  );
  // 撤销即删（Q8）：从已禁用/已撤销知识源落库的素材卡不再参与检索。
  // 卡片本身不物理删（思想资产归作者），但撤销后不应继续被 AI 拿来引用。
  const revokedRefs = new Set(allSources.filter((s) => !s.enabled).map((s) => s.id));
  const tokens = queryTokens(query);
  const supports = query.trim().slice(0, 120);
  const limit = options?.limit ?? 5;
  const hits: ResearchHit[] = [];

  for (const source of sources) {
    if (!source.content.trim()) continue;
    for (const passage of splitPassages(source.content)) {
      const lower = passage.toLowerCase();
      const score = tokens.reduce((n, t) => n + (lower.includes(t) ? 1 : 0), 0);
      if (score === 0) continue;
      const summary = {
        source: sourceKindFor(source.kind) as ResearchHit['source'],
        sourceRef: source.id,
        sourceName: source.name,
        content: passage.slice(0, 240),
      };
      const wrapped = wrappedSummary(summary);
      hits.push({
        ...summary,
        ...(wrapped ? { wrappedContent: wrapped } : {}),
        tag: 'evidence',
        supports,
        counter: extractCounter(passage),
        score,
      });
    }
  }

  // 已带的资料类素材卡也参与检索，反证从卡里带出，不重新编造
  for (const card of cards) {
    if (card.source !== 'knowledge' && card.source !== 'external') continue;
    if (revokedRefs.has(card.sourceRef)) continue;
    const lower = card.content.toLowerCase();
    const score = tokens.reduce((n, t) => n + (lower.includes(t) ? 1 : 0), 0);
    if (score === 0) continue;
    const summary = {
      source: card.source as ResearchHit['source'],
      sourceRef: card.sourceRef || card.id,
      sourceName: card.sourceRef ? '知识卡片' : '已存素材',
      content: card.content.slice(0, 240),
    };
    const wrapped = wrappedSummary(summary);
    hits.push({
      ...summary,
      ...(wrapped ? { wrappedContent: wrapped } : {}),
      tag: card.tag,
      supports,
      counter: card.counter,
      score,
    });
  }

  // 同一段内容可能同时来自知识源正文与已存卡片，按内容去重（保留先出现的），
  // 避免重复检索把素材库灌满同一段。
  const seen = new Set<string>();
  const unique = hits.filter((h) => {
    const key = h.content.trim();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  unique.sort((a, b) => b.score - a.score);
  return {
    hits: unique.slice(0, limit),
    sourceCount: sources.length,
    empty: unique.length === 0,
  };
}
