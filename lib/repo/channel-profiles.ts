import 'server-only';
import { and, desc, eq, isNull, or } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db/client';
import { channelProfiles, type ChannelProfileRow } from '@/lib/db/schema';
import { CHANNEL_FAMILY_IDS } from '@/lib/p11/taxonomy';

const channelProfileSchema = z.object({
  family: z.enum(CHANNEL_FAMILY_IDS),
  platformKey: z.string().trim().min(1).max(120),
  version: z.string().trim().min(1).max(80),
  specJson: z.record(z.string(), z.unknown()),
  source: z.string().trim().max(300).default(''),
  sourceUrl: z.string().trim().max(1000).default(''),
  effectiveDate: z.coerce.date().optional(),
  verifiedAt: z.coerce.date().optional(),
  isActive: z.boolean().default(true),
});

export type CreateChannelProfileInput = z.input<typeof channelProfileSchema>;

/** 系统内置（owner_id 为空）与作者自己的规格都可见；不能伪造 ownerId。 */
export async function listChannelProfiles(
  ownerId: string,
  options: { family?: string | undefined; includeInactive?: boolean | undefined } = {},
): Promise<ChannelProfileRow[]> {
  const visible = or(isNull(channelProfiles.ownerId), eq(channelProfiles.ownerId, ownerId));
  const conditions = options.family
    ? [visible, eq(channelProfiles.family, options.family)]
    : [visible];
  if (!options.includeInactive) conditions.push(eq(channelProfiles.isActive, true));
  return db
    .select()
    .from(channelProfiles)
    .where(and(...conditions))
    .orderBy(desc(channelProfiles.createdAt));
}

/** 作者只能创建自己的渠道 Profile；ownerId 取会话，不接受请求体传入。 */
export async function createChannelProfile(
  ownerId: string,
  raw: unknown,
): Promise<ChannelProfileRow> {
  const parsed = channelProfileSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? '渠道 Profile 校验失败');
  }
  const [row] = await db
    .insert(channelProfiles)
    .values({ ...parsed.data, ownerId })
    .returning();
  if (!row) throw new Error('渠道 Profile 写入失败：数据库没有返回记录');
  return row;
}
