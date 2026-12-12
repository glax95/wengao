import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import {
  adoptAiOutputBlock,
  BlockValidationError,
  confirmOutputBlock,
} from '@/lib/repo/output-blocks';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const actionSchema = z.object({
  action: z.enum(['confirm', 'adopt']),
  confirmedBy: z.string().trim().min(1).max(200).optional(),
});

/** P11.3 作者逐块确认/采纳：只在当前版本写 confirmed_by，历史版本不动。 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; blockId: string }> },
) {
  const ownerId = await requireOwnerId();
  const { id, blockId } = await params;
  if (!UUID.test(id) || !UUID.test(blockId)) {
    return NextResponse.json({ error: 'id 格式不正确' }, { status: 400 });
  }
  const raw: unknown = await request.json().catch(() => null);
  const parsed = actionSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? '请求格式不对' },
      { status: 400 },
    );
  }
  const confirmedBy = parsed.data.confirmedBy ?? ownerId;
  try {
    const block = parsed.data.action === 'adopt'
      ? await adoptAiOutputBlock(ownerId, id, blockId, confirmedBy)
      : await confirmOutputBlock(ownerId, id, blockId, confirmedBy);
    return NextResponse.json({ block });
  } catch (error) {
    if (error instanceof BlockValidationError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.message.includes('找不到') ? 404 : 400 },
      );
    }
    throw error;
  }
}
