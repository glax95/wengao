import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerId } from '@/lib/auth/session';
import { actOnCandidate, CandidateTransitionError } from '@/lib/repo/p157-candidates';
import { confirmTopicCandidate } from '@/lib/p15/topic-service';
import { createJob, JobError } from '@/lib/p15/jobs';
import { getDiscoveryCandidate } from '@/lib/repo/p157-candidates';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const schema = z.object({
  action: z.enum(['modify', 'accept', 'snooze', 'reject', 'deep_dig', 'to_topic']),
  title: z.string().trim().min(2).max(120).optional(),
  angle: z.string().trim().min(2).max(2000).optional(),
  note: z.string().max(1000).optional(),
  requestKey: z.string().max(200).optional(),
});

const ACTION_STATUS: Record<string, string> = {
  accept: 'accepted', snooze: 'snoozed', reject: 'rejected',
};

/** 作者操作候选；所有写操作 owner 校验 + request_key 幂等，深层挖掘转后台任务。 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const ownerId = await requireOwnerId();
  const { id } = await context.params;
  const raw: unknown = await request.json().catch(() => null);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? '请求不合法' }, { status: 400 });
  const b = parsed.data;
  const requestKey = b.requestKey ?? createHash('sha256')
    .update([ownerId, id, b.action, b.title ?? '', b.angle ?? '', b.note ?? ''].join('\u0000'))
    .digest('hex');

  try {
    if (b.action === 'deep_dig') {
      const detail = await getDiscoveryCandidate(ownerId, id);
      if (!detail) return NextResponse.json({ error: '候选不存在或无权访问' }, { status: 404 });
      const { job, created } = await createJob({
        ownerId,
        jobType: 'topic_discovery',
        idempotencyKey: createHash('sha256').update(`${ownerId}\u0000${requestKey}:deep_dig`).digest('hex'),
        inputJson: {
          keyword: detail.candidate.coreQuestion.slice(0, 120) || detail.candidate.title,
          sourceTypes: [...new Set(detail.sources.map((s) => s.sourceType))],
          includeInsights: true,
          mode: 'ai',
        },
        maxActiveJobs: 2,
      });
      await actOnCandidate({ ownerId, candidateId: id, action: 'deep_dig', note: b.note, requestKey });
      return NextResponse.json({ jobId: job.id, status: job.status, created }, { status: created ? 202 : 200 });
    }

    if (b.action === 'to_topic') {
      const confirmed = await confirmTopicCandidate(ownerId, id);
      if (!confirmed.topicId) return NextResponse.json({ error: confirmed.reason }, { status: 400 });
      const updated = await actOnCandidate({
        ownerId,
        candidateId: id,
        action: 'to_topic',
        topicId: confirmed.topicId,
        note: b.note,
        requestKey,
      });
      return NextResponse.json({ topicId: confirmed.topicId, created: confirmed.created, candidate: updated?.candidate });
    }

    const updated = await actOnCandidate({
      ownerId,
      candidateId: id,
      action: b.action,
      status: ACTION_STATUS[b.action],
      title: b.title,
      angle: b.angle,
      note: b.note,
      requestKey,
    });
    if (!updated) return NextResponse.json({ error: '候选不存在或无权访问' }, { status: 404 });
    return NextResponse.json(updated);
  } catch (error) {
    if (error instanceof CandidateTransitionError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof JobError) {
      return NextResponse.json({ error: error.message }, { status: 429 });
    }
    return NextResponse.json({ error: error instanceof Error ? error.message : '操作失败' }, { status: 500 });
  }
}
