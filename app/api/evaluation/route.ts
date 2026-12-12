import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { assertOwnsProject } from '@/lib/repo/writing';
import {
  addBlindReview,
  addEvaluationResult,
  ensureEvaluationRubrics,
  listBlindReviewGroups,
  listBlindReviews,
  listEvaluationResults,
  listRubrics,
} from '@/lib/repo/evaluation';
import { EVALUATION_SOURCES, VERDICTS } from '@/lib/p11/evaluation';

/**
 * P11.5 评价 API：四层 Rubric + 逐项评价结果 + 配对盲评。
 *
 * 纪律：
 * - 所有入口先 requireOwnerId，再逐次校验项目/输出归属；
 * - 手工入口不接受 source=ai（模型评价只能由系统写入），平台数据必须附来源；
 * - 只返回逐项结果，不返回任何总分或完成度。
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = z.string().uuid();
const MANUAL_SOURCES = EVALUATION_SOURCES.filter((source) => source !== 'ai');

const bodySchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('record'),
    projectId: UUID,
    outputId: UUID,
    rubricId: UUID,
    criterionKey: z.string().min(1).max(80),
    source: z.enum(EVALUATION_SOURCES),
    verdict: z.enum(VERDICTS),
    resultText: z.string().max(2000).optional(),
    evidenceRefs: z.array(z.string().min(1).max(500)).max(20).default([]),
    blockId: UUID.optional(),
    snapshotId: UUID.optional(),
  }),
  z.object({
    action: z.literal('blind'),
    projectId: UUID,
    outputId: UUID,
    pairedGroupId: UUID,
    reviewerAlias: z.string().min(1).max(40),
    source: z.enum(['author', 'reader', 'platform']),
    scores: z.record(z.number()).default({}),
    notes: z.string().max(1000).optional(),
  }),
]);

function bad(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

function fail(error: unknown) {
  const message = error instanceof Error ? error.message : '操作失败，请重试';
  return bad(message, /找不到/.test(message) ? 404 : 400);
}

export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const params = new URL(request.url).searchParams;
  const projectId = params.get('projectId') ?? '';
  const outputId = params.get('outputId') ?? '';
  if (!UUID.safeParse(projectId).success) return bad('项目 id 不合法');
  if (outputId && !UUID.safeParse(outputId).success) return bad('输出 id 不合法');
  if (!(await assertOwnsProject(ownerId, projectId))) return bad('找不到这本稿子', 404);

  try {
    await ensureEvaluationRubrics(ownerId);
    const rubrics = await listRubrics(ownerId);
    const results = outputId ? await listEvaluationResults(ownerId, projectId, outputId) : [];
    const reviews = await listBlindReviews(ownerId, projectId);
    const groups = await listBlindReviewGroups(ownerId, projectId);
    return NextResponse.json({
      rubrics: rubrics.map((row) => ({
        id: row.id,
        level: row.level,
        rubricKey: row.rubricKey,
        version: row.version,
        criteria: row.criteriaJson,
      })),
      results: results.map((row) => ({
        id: row.id,
        level: row.level,
        rubricKey: row.rubricKey,
        criterionKey: row.criterionKey,
        criterionLabel: row.criterionLabel,
        source: row.source,
        verdict: row.verdict,
        resultText: row.resultText,
        evidenceRefs: row.evidenceRefs,
        blockId: row.blockId,
        snapshotId: row.snapshotId,
        createdAt: row.createdAt,
      })),
      blindReviews: reviews.map((row) => ({
        id: row.id,
        pairedGroupId: row.pairedGroupId,
        outputId: row.outputId,
        reviewerAlias: row.reviewerAlias,
        source: row.source,
        scores: row.scoresJson,
        createdAt: row.createdAt,
      })),
      blindGroups: groups,
      manualSources: MANUAL_SOURCES,
    });
  } catch (error) {
    return fail(error);
  }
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
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? '参数不合法');
  const input = parsed.data;

  try {
    if (input.action === 'record') {
      if (input.source === 'ai') {
        return bad('AI 评价只能由系统写入，手工录入不能标成 ai');
      }
      const row = await addEvaluationResult({
        ownerId,
        projectId: input.projectId,
        outputId: input.outputId,
        rubricId: input.rubricId,
        criterionKey: input.criterionKey,
        source: input.source,
        verdict: input.verdict,
        resultText: input.resultText ?? '',
        evidenceRefs: input.evidenceRefs,
        blockId: input.blockId ?? null,
        snapshotId: input.snapshotId ?? null,
        enteredBy: 'author',
      });
      return NextResponse.json({ ok: true, resultId: row.id, message: '已记录这一项判定' });
    }

    const row = await addBlindReview({
      ownerId,
      projectId: input.projectId,
      outputId: input.outputId,
      pairedGroupId: input.pairedGroupId,
      reviewerAlias: input.reviewerAlias,
      source: input.source,
      scores: input.scores,
      notes: input.notes ?? '',
    });
    return NextResponse.json({ ok: true, reviewId: row.id, message: '已记录一份盲评；样本不足时只作参考' });
  } catch (error) {
    return fail(error);
  }
}
