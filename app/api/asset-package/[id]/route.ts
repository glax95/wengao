import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { ASSET_FORMAT, ASSET_VERSION, exportAssetPackage } from '@/lib/asset-package/service';

/**
 * P8.6 项目资产包导出（ZIP）；P11.6 升到 v2。
 * 只导出本人项目，凭证仅留状态位，无密钥明文。
 * v2 额外带多输出/结构化块/Profile 与快照/规则适用范围/工具选用/关系端点/沉淀候选/评价结果；
 * 全局表达偏好不随项目包走（见 /api/owner-profile-data 的作者个人资料包）。
 */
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
      'content-disposition': `attachment; filename="wengao-asset-v${ASSET_VERSION}-${id}.zip"`,
      'cache-control': 'no-store',
      'x-asset-format': ASSET_FORMAT,
      'x-asset-version': String(ASSET_VERSION),
      // 格式名保持 wengao-asset-v1 以识别旧包；版本号才是真实契约版本。
      'x-asset-note': 'v2-includes-outputs-profiles-endpoints-evaluations',
    },
  });
}
