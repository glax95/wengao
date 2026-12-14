import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerId } from '@/lib/auth/session';
import {
  appendEvolution,
  listEvolution,
  seedEvolutionFromConflict,
} from '@/lib/repo/thought-evolution';
import type { P15EvidenceRef } from '@/lib/db/schema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const phaseEnum = z.enum(['earliest', 'supplement', 'evidence', 'counterexample', 'correction', 'current']);
const appendSchema = z.object({
  ideaCardId: z.string().uuid(),
  phase: phaseEnum,
  beforeText: z.string().max(4000).default(''),
  afterText: z.string().max(4000).default(''),
  sourceRefs: z.array(z.object({
    type: z.enum(['daily_entry', 'idea_card', 'topic', 'writing_output', 'knowledge_source']),
    id: z.string().uuid(),
    excerpt: z.string().max(200).optional(),
  })).max(10).default([]),
});

/** 读取某思想对象的演变时间线（前后原文 + 时间 + 来源）。 */
export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const ideaCardId = new URL(request.url).searchParams.get('ideaCardId') ?? '';
  if (!/^[0-9a-f-]{36}$/i.test(ideaCardId)) return NextResponse.json({ error: '思想卡编号不合法' }, { status: 400 });
  const result = await listEvolution(ownerId, ideaCardId);
  if (!result.card) return NextResponse.json({ error: '思想卡不存在或无权访问' }, { status: 404 });
  return NextResponse.json(result);
}

/** 追加一个演变阶段。 */
export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  if (body.seedFromInsightId && body.ideaCardId) {
    if (typeof body.seedFromInsightId !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.seedFromInsightId)) {
      return NextResponse.json({ error: '洞察编号不合法' }, { status: 400 });
    }
    const seeded = await seedEvolutionFromConflict({
      ownerId,
      ideaCardId: String(body.ideaCardId),
      insightId: body.seedFromInsightId,
    });
    if (seeded === null) return NextResponse.json({ error: '无法从该洞察生成演变，或思想卡不属于当前作者' }, { status: 400 });
    return NextResponse.json({ timeline: seeded }, { status: 201 });
  }
  const parsed = appendSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: '演变参数不合法' }, { status: 400 });
  const b = parsed.data;
  const event = await appendEvolution({
    ownerId,
    ideaCardId: b.ideaCardId,
    phase: b.phase,
    beforeText: b.beforeText,
    afterText: b.afterText,
    sourceRefs: b.sourceRefs as P15EvidenceRef[],
  });
  if (!event) return NextResponse.json({ error: '思想卡不存在或无权访问' }, { status: 404 });
  return NextResponse.json({ event }, { status: 201 });
}
