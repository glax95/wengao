import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { importAssetPackage, preflightAssetPackage } from '@/lib/asset-package/service';
import { toImportReportResponse } from '@/lib/asset-package/import-report';
import { ZIP_LIMITS } from '@/lib/asset-package/zip';

/**
 * P8.6 项目资产包导入；P11.6 起返回逐条导入报告。
 * 预检（可单独调用，x-preflight-only: 1）→ 单事务导入，失败整体回滚不留半成品。
 * 报告区分：逐节计数、被跳过的节、ID 未映射行、来源待核验候选、凭证需重配警告、跨项目外部端点。
 */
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
    return NextResponse.json({
      ...preflight.result,
      ...toImportReportResponse(preflight.result.report),
    });
  }
  const result = await importAssetPackage(buf, ownerId);
  if (!result.ok) return NextResponse.json({ error: result.reason }, { status: 400 });
  return NextResponse.json({
    ok: true,
    projectId: result.projectId,
    counts: result.counts,
    ...toImportReportResponse(result.report),
  });
}
