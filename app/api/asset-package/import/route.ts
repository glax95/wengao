import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { importAssetPackage, preflightAssetPackage } from '@/lib/asset-package/service';
import { ZIP_LIMITS } from '@/lib/asset-package/zip';

/** P8.6：项目资产包导入。预检（可单独调用）→ 事务导入，失败无半成品。 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const buf = Buffer.from(await request.arrayBuffer());
  if (buf.length > ZIP_LIMITS.maxArchiveBytes) {
    return NextResponse.json({ error: '资产包过大' }, { status: 413 });
  }
  const preflight = await preflightAssetPackage(buf, ownerId);
  if (!preflight.result.ok) {
    return NextResponse.json({ error: preflight.result.reason }, { status: 400 });
  }
  if (request.headers.get('x-preflight-only') === '1') {
    return NextResponse.json(preflight.result);
  }
  const result = await importAssetPackage(buf, ownerId);
  if (!result.ok) return NextResponse.json({ error: result.reason }, { status: 400 });
  return NextResponse.json({ ok: true, projectId: result.projectId, counts: result.counts });
}
