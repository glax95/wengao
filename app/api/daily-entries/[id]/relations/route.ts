import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import {
  addEntryRelation, removeEntryRelation, listEntryRelations, searchRelationTargets,
  RelationAccessError, type RelationKind,
} from '@/lib/repo/daily-entry-relations';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ id: string }> };

const TARGET_KINDS: readonly RelationKind[] = ['topic', 'idea_card', 'writing_task', 'knowledge_source', 'daily_entry'];

/** 列出关联（带标题、状态与可用性），或按 ?search=&targetKind= 搜索可关联目标。 */
export async function GET(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  const url = new URL(request.url);
  const search = url.searchParams.get('search');
  const targetKind = url.searchParams.get('targetKind');

  try {
    // 搜索模式：给「关联到」入口用，返回真实目标的标题而不是 UUID。
    if (search !== null && targetKind) {
      if (!TARGET_KINDS.includes(targetKind as RelationKind)) {
        return NextResponse.json({ error: '关联类型不合法' }, { status: 400 });
      }
      const candidates = await searchRelationTargets(ownerId, targetKind as RelationKind, search);
      return NextResponse.json({ candidates });
    }
    return NextResponse.json({ relations: await listEntryRelations(ownerId, id) });
  } catch (error) {
    if (error instanceof RelationAccessError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
}

/**
 * 建立关联：两端同 owner 校验、ID 格式校验、语义枚举校验。
 * P13.8.6：软删除记录不能新增关联；解除关联只删关联行，不删目标对象。
 */
export async function POST(request: Request, { params }: Ctx) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  const raw: unknown = await request.json().catch(() => null);
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  try {
    const relation = await addEntryRelation(
      ownerId, id, body.targetKind, String(body.targetId ?? ''),
      typeof body.relationNote === 'string' ? body.relationNote : '',
      body.semantic,
    );
    return NextResponse.json({ relation }, { status: 201 });
  } catch (error) {
    // 校验类错误回 400/404，不让非法输入变成 500。
    if (error instanceof RelationAccessError) {
      const status = error.message.includes('找不到') ? 404 : 400;
      return NextResponse.json({ error: error.message }, { status });
    }
    throw error;
  }
}

export async function DELETE(request: Request, _ctx: Ctx) {
  const ownerId = await requireOwnerId();
  const relationId = new URL(request.url).searchParams.get('relationId') ?? '';
  try {
    await removeEntryRelation(ownerId, relationId);
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof RelationAccessError) return NextResponse.json({ error: error.message }, { status: 404 });
    throw error;
  }
}
