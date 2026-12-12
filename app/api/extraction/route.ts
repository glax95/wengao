import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { assertOwnsProject } from '@/lib/repo/writing';
import {
  decideExtractionCandidate,
  listExtractionCandidates,
  saveExtractionCandidates,
} from '@/lib/repo/asset-extraction';
import { extractCandidates } from '@/lib/knowledge/extract';
import { suggestWithAi, type AiSuggestion } from '@/lib/knowledge/extract-ai';
import { resolveConfig } from '@/lib/llm/client';
import { invokeModel } from '@/lib/llm/invoke';

/**
 * P11.4b 文章→资产反向沉淀 API（只读列表 + 规则初筛 + AI 补充建议 + 作者处置）。
 *
 * 纪律：候选不是资产；AI 建议一律 pending 并标「AI 建议」，作者逐条确认才落 idea_cards。
 * 所有入口先鉴权，项目作用域一律 assertOwnsProject，跨 owner 直接拒绝。
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = z.string().uuid();

const bodySchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('extract'),
    projectId: UUID,
    chapterId: UUID,
    chapterTitle: z.string().max(200).optional(),
    chapterBody: z.string().min(1).max(200_000),
    limit: z.number().int().min(1).max(20).optional(),
    /** 写作输出块来源（可选）：给了 blockId 就按 output_block 来源落库，正文以块版本为准 */
    outputId: UUID.optional(),
    blockId: UUID.optional(),
    /** 是否再让模型补一轮建议（默认不调模型） */
    withAi: z.boolean().optional(),
  }),
  z.object({
    action: z.literal('decide'),
    candidateId: UUID,
    decision: z.enum(['confirmed', 'modified', 'rejected']),
    content: z.string().max(4000).optional(),
    reason: z.string().max(500).optional(),
  }),
]);

const DECISION_LABELS: Record<string, string> = {
  confirmed: '已沉淀为思想资产',
  modified: '已按你的修改沉淀',
  rejected: '已拒绝，不沉淀',
};

function bad(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

function fail(error: unknown) {
  const message = error instanceof Error ? error.message : '操作失败，请重试';
  const status = /找不到/.test(message) ? 404 : 400;
  return bad(message, status);
}

/** 模型必须回 JSON 数组；解析失败返回空数组而不是编造建议。 */
function parseSuggestions(text: string): AiSuggestion[] {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end <= start) return [];
  try {
    const parsed: unknown = JSON.parse(text.slice(start, end + 1));
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      if (!item || typeof item !== 'object') return [];
      const record = item as Record<string, unknown>;
      const quote = typeof record.quote === 'string' ? record.quote : '';
      if (!quote) return [];
      return [{
        quote,
        ...(typeof record.objectType === 'string' ? { objectType: record.objectType } : {}),
        ...(typeof record.category === 'string' ? { category: record.category } : {}),
        ...(typeof record.rationale === 'string' ? { rationale: record.rationale } : {}),
      }];
    });
  } catch {
    return [];
  }
}

/** 列表：默认只给 pending，资产页需要什么状态就传什么状态。 */
export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const params = new URL(request.url).searchParams;
  const projectId = params.get('projectId') ?? '';
  const status = params.get('status') ?? undefined;
  if (!UUID.safeParse(projectId).success) return bad('项目 id 不合法');
  if (!(await assertOwnsProject(ownerId, projectId))) return bad('找不到这本稿子', 404);
  if (status && !['pending', 'confirmed', 'modified', 'rejected'].includes(status)) return bad('状态不合法');
  const candidates = await listExtractionCandidates(ownerId, projectId, status);
  return NextResponse.json({
    candidates: candidates.map((c) => ({
      id: c.id,
      objectType: c.objectType,
      category: c.category,
      quote: c.quote,
      content: c.content,
      offset: c.offset ?? c.segmentOffset,
      length: c.length ?? c.segmentLength,
      status: c.status,
      reason: c.reason,
      sourceChapterTitle: c.sourceChapterTitle,
      sourceKind: c.sourceKind,
      generationSource: c.generationSource,
      sourceVersionId: c.sourceVersionId,
      contentHash: c.contentHash,
      createdAt: c.createdAt,
    })),
  });
}

export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return bad('请求体不是合法 JSON');
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return bad('参数不合法');
  const input = parsed.data;

  try {
    if (input.action === 'decide') {
      const result = await decideExtractionCandidate({
        ownerId,
        candidateId: input.candidateId,
        decision: input.decision,
        ...(input.content !== undefined ? { content: input.content } : {}),
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
      });
      return NextResponse.json({
        ok: true,
        message: DECISION_LABELS[input.decision] ?? '已处理',
        cardId: result?.cardId ?? null,
      });
    }

    if (!(await assertOwnsProject(ownerId, input.projectId))) return bad('找不到这本稿子', 404);
    const ruleCandidates = extractCandidates({
      chapterId: input.chapterId,
      title: input.chapterTitle ?? '',
      body: input.chapterBody,
      existingContents: [],
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
    });
    const candidates = [...ruleCandidates];
    let aiReport: { accepted: number; rejected: number; failure: string } | null = null;

    if (input.withAi) {
      const config = resolveConfig();
      const outcome = await suggestWithAi({
        title: input.chapterTitle ?? '',
        body: input.chapterBody,
        known: ruleCandidates.map((c) => c.quote),
        call: async (req) => {
          const invoked = await invokeModel({
            ownerId,
            projectId: input.projectId,
            purpose: 'extract',
            promptVersion: 'extract-ai-v1',
            config,
            messages: [
              {
                role: 'system',
                content: '你是写作素材整理助手。只从给定正文里挑出可以长期复用的思想片段，逐字摘抄，不得改写或补写。只输出 JSON 数组，元素形如 {"quote":"原文逐字片段","objectType":"claim|experience|evidence|counter|fact|preference","rationale":"为什么值得沉淀"}。没有合适片段就输出 []。',
              },
              {
                role: 'user',
                content: `标题：${req.title}\n已由规则命中的句子（不要重复）：\n${req.knownQuotes.join('\n') || '（无）'}\n\n正文：\n${req.body.slice(0, 20_000)}`,
              },
            ],
          });
          if (invoked.kind !== 'success') throw new Error(invoked.reason ?? '模型调用失败');
          return parseSuggestions(invoked.text);
        },
      });
      candidates.push(...outcome.candidates);
      aiReport = { accepted: outcome.accepted, rejected: outcome.rejected, failure: outcome.failure };
    }

    const saved = await saveExtractionCandidates({
      ownerId,
      projectId: input.projectId,
      chapterId: input.chapterId,
      chapterTitle: input.chapterTitle ?? '',
      chapterBody: input.chapterBody,
      candidates,
      ...(input.outputId !== undefined ? { outputId: input.outputId } : {}),
      ...(input.blockId !== undefined ? { blockId: input.blockId } : {}),
    });
    return NextResponse.json({
      ok: true,
      saved,
      ruleCount: ruleCandidates.length,
      ai: aiReport,
      message: saved > 0 ? `新增 ${saved} 条待你确认的沉淀候选` : '没有新的可沉淀片段',
    });
  } catch (error) {
    return fail(error);
  }
}
