import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import {
  addOutputBlock,
  listOutputBlocks,
  OutputBlockNotFoundError,
} from '@/lib/repo/output-blocks';
import { noteWritingProgressForBlock } from '@/lib/repo/writing-carry';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const blockSchema = z.object({
  ordinal: z.number().int().positive().optional(),
  blockType: z.string().trim().min(1).max(80),
  title: z.string().trim().max(300).optional(),
  content: z.string().min(1).max(50000),
  structured: z.record(z.string(), z.unknown()).optional(),
  sourceRefs: z.array(z.unknown()).max(100).optional(),
  createdBy: z.enum(['user', 'ai']).optional(),
});

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: 'id 格式不正确' }, { status: 400 });
  try {
    return NextResponse.json({ blocks: await listOutputBlocks(ownerId, id) });
  } catch (error) {
    if (error instanceof OutputBlockNotFoundError) {
      return NextResponse.json({ error: '找不到该写作输出' }, { status: 404 });
    }
    return NextResponse.json({ error: '读取正文块失败' }, { status: 500 });
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: 'id 格式不正确' }, { status: 400 });
  const raw: unknown = await request.json().catch(() => null);
  const parsed = blockSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? '请求格式不对' },
      { status: 400 },
    );
  }
  try {
    const block = await addOutputBlock(ownerId, { outputId: id, ...parsed.data });
    // P13.5：正文已成功保存且内容哈希真实变化才记写作进展。记账失败不影响已保存的正文。
    try {
      await noteWritingProgressForBlock(ownerId, id, block);
    } catch (error) {
      console.error('P13.5 写作进展记录失败：', error instanceof Error ? error.message : '未知错误');
    }
    return NextResponse.json({ block }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : '正文块写入失败';
    return NextResponse.json({ error: message }, { status: message.includes('找不到') ? 404 : 400 });
  }
}
