import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerId } from '@/lib/auth/session';
import { createTopicCandidate, listTopicCandidates } from '@/lib/p15/topic-service';
import type { P15EvidenceRef } from '@/lib/db/schema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z.object({
  reviewId: z.string().uuid().optional(),
  sourceRefs: z.array(z.object({
    type: z.enum(['daily_entry', 'idea_card', 'topic', 'writing_output', 'knowledge_source']),
    id: z.string().uuid(),
    excerpt: z.string().max(200).optional(),
  })).min(1).max(20),
  title: z.string().trim().min(2).max(300),
  why: z.string().trim().max(2000).default(''),
  coreAngle: z.string().trim().max(2000).default(''),
  audience: z.string().trim().max(1000).default(''),
  suggestedForms: z.array(z.string().max(40)).max(8).default([]),
  suggestedPurposes: z.array(z.string().max(40)).max(8).default([]),
  suggestedChannels: z.array(z.string().max(40)).max(8).default([]),
  evidenceGaps: z.array(z.string().trim().min(1).max(500)).max(20).default([]),
});

/** 列出候选。 */
export async function GET() {
  const ownerId = await requireOwnerId();
  return NextResponse.json({ candidates: await listTopicCandidates(ownerId) });
}

/** 从单条/多条记录创建候选（作者确认前不建 Topic）。 */
export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? '候选参数不合法' }, { status: 400 });
  const b = parsed.data;
  const result = await createTopicCandidate({
    ownerId,
    ...(b.reviewId ? { reviewId: b.reviewId } : {}),
    sourceRefs: b.sourceRefs as P15EvidenceRef[],
    title: b.title,
    why: b.why,
    coreAngle: b.coreAngle,
    audience: b.audience,
    suggestedForms: b.suggestedForms,
    suggestedPurposes: b.suggestedPurposes,
    suggestedChannels: b.suggestedChannels,
    evidenceGaps: b.evidenceGaps,
  });
  if (!result.candidate) return NextResponse.json({ error: result.reason }, { status: 400 });
  return NextResponse.json(result, { status: 201 });
}
