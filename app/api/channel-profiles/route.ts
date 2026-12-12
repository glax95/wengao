import { z } from 'zod';
import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { CHANNEL_FAMILY_IDS } from '@/lib/p11/taxonomy';
import { createChannelProfile, listChannelProfiles } from '@/lib/repo/channel-profiles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const querySchema = z.object({ family: z.enum(CHANNEL_FAMILY_IDS).optional() });

export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const raw = Object.fromEntries(new URL(request.url).searchParams.entries());
  const parsed = querySchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: '查询参数不合法' }, { status: 400 });
  return NextResponse.json({ profiles: await listChannelProfiles(ownerId, parsed.data) });
}

export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  try {
    const profile = await createChannelProfile(ownerId, raw);
    return NextResponse.json({ profile }, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '渠道 Profile 校验失败' },
      { status: 400 },
    );
  }
}
