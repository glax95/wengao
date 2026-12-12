import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { exportAssetPackage } from '@/lib/asset-package/service';

/** P8.6：项目资产包导出（ZIP）。只导出本人项目，凭证仅留状态位，无密钥明文。 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ownerId = await requireOwnerId();
  const zip = await exportAssetPackage(ownerId, id);
  if (!zip) return NextResponse.json({ error: '找不到这本稿子' }, { status: 404 });
  return new Response(new Uint8Array(zip), {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="wengao-asset-${id}.zip"`,
      'cache-control': 'no-store',
    },
  });
}
