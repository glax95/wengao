import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireOwnerId } from '@/lib/auth/session';
import { getTimezoneSetting, initTimezoneIfUnset, setOwnerTimezone } from '@/lib/repo/user-settings';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const putSchema = z.object({
  timezone: z.string().trim().min(1).max(64),
  /** 只在首次初始化时使用：已有设置不会被这份请求覆盖。 */
  initOnly: z.boolean().optional(),
});

/** 读取当前时区设置与来源（owner = 作者设置过，default = 回退值）。 */
export async function GET() {
  const ownerId = await requireOwnerId();
  return NextResponse.json(await getTimezoneSetting(ownerId));
}

/**
 * 保存时区。改时区只影响此后写入的业务日期，历史 local_date 不回填（P13.8.1 §2.2.3）。
 * 非法时区返回 400，不落库、不返回 500。
 */
export async function PUT(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const parsed = putSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: '时区参数不合法' }, { status: 400 });
  }
  try {
    if (parsed.data.initOnly) {
      const result = await initTimezoneIfUnset(ownerId, parsed.data.timezone);
      return NextResponse.json({ ...result.setting, initialized: result.initialized });
    }
    return NextResponse.json(await setOwnerTimezone(ownerId, parsed.data.timezone));
  } catch (error) {
    const message = error instanceof Error ? error.message : '时区不合法';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
