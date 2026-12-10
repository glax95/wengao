import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { getBookForExport } from '@/lib/repo/writing';
import { getStyleProfile, saveStyleProfile } from '@/lib/repo/growth';
import { listIdeaCards, ownsProject } from '@/lib/repo/conversation';
import { computeDna, emptyDna } from '@/lib/agent/dna';

/**
 * 写作 DNA 画像（P3，文档二第二部分）。
 * - GET：取本人画像（没有则空档，不编造）。
 * - POST：从某本书的作者正文 + 作者本人素材卡确定性重算并保存；
 *   只统计 source=user 的数据，AI 草稿/检索资料一律不进画像。
 * 无 MITM：路由内 requireOwnerId，项目归属校验走仓储层。
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const postSchema = z.object({ projectId: z.string().uuid() });

function view(profile: Awaited<ReturnType<typeof getStyleProfile>>) {
  return {
    dimensions: profile.dimensions,
    evidence: profile.evidence,
    updatedAt: profile.updatedAt.toISOString(),
  };
}

export async function GET() {
  const ownerId = await requireOwnerId();
  const profile = await getStyleProfile(ownerId);
  return NextResponse.json({ profile: view(profile) });
}

export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const parsed = postSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: 'projectId 格式不对' }, { status: 400 });
  }
  const { projectId } = parsed.data;
  if (!(await ownsProject(ownerId, projectId))) {
    return NextResponse.json({ error: '找不到这本稿子' }, { status: 404 });
  }

  const book = await getBookForExport(ownerId, projectId);
  const cards = await listIdeaCards(ownerId, projectId);
  if (!book || book.chapters.length === 0) {
    // 没有作者正文时保存一个明确的空档，不用 0 分冒充画像
    const empty = emptyDna();
    const saved = await saveStyleProfile(ownerId, empty);
    return NextResponse.json({ profile: view(saved), sampleCount: 0 });
  }
  const bodies = book.chapters.map((c) => `${c.claim}\n${c.body}`);
  const result = computeDna(bodies, cards);
  const saved = await saveStyleProfile(ownerId, result);
  return NextResponse.json({ profile: view(saved), sampleCount: result.sampleCount });
}
