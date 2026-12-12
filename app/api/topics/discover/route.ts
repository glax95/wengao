import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { searchPersonalKnowledge } from '@/lib/repo/personal-knowledge';
import { listTopics } from '@/lib/repo/topics';
import { discoverTopics } from '@/lib/p12/topic-discovery';
import {
  beginDiscoveryRun, finishDiscoveryRun, listRecommendations, saveRecommendations,
} from '@/lib/repo/topic-discovery';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 只接受 uuid 或 1–120 字的可控焦点词，作为幂等键的一部分，不接收任意大对象。 */
function normalizeFocus(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 120) : '';
}

/**
 * P12.3 选题发现：默认确定性分析，来源全部来自真实个人知识检索。
 * requestKey 由作者传入或按 focus+audience 派生，重试不重复创建推荐。
 */
export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const focus = normalizeFocus(body.focus);
  const audience = normalizeFocus(body.audience);
  const requestKey = typeof body.requestKey === 'string' && body.requestKey.trim()
    ? body.requestKey.trim().slice(0, 200)
    : `focus:${focus}|audience:${audience}`;

  try {
    const run = await beginDiscoveryRun({ ownerId, requestKey, focus, audience });
    if (run.reused) {
      const existing = await listRecommendations(ownerId, run.id);
      return NextResponse.json({ runId: run.id, reused: true, insufficient: false, recommendations: existing });
    }

    const [hits, existingTopics] = await Promise.all([
      searchPersonalKnowledge(ownerId, { query: focus, limit: 30 }),
      listTopics(ownerId, { limit: 200 }),
    ]);
    const result = discoverTopics({
      hits,
      existingTopics: existingTopics.map((t) => ({
        id: t.id, title: t.title, rawInput: t.rawInput, dedupeHash: t.dedupeHash,
      })),
      works: [],
      focus,
      limit: 5,
    });
    await saveRecommendations(ownerId, run.id, result.suggestions);
    await finishDiscoveryRun(ownerId, run.id, {
      status: 'done',
      count: result.suggestions.length,
      ...(result.insufficient ? { errorKind: 'insufficient_material' } : {}),
    });
    const recommendations = await listRecommendations(ownerId, run.id);
    return NextResponse.json({
      runId: run.id,
      reused: false,
      insufficient: result.insufficient,
      reason: result.reason,
      recommendations,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '选题发现失败';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
