import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { OWNER_PROFILE_FORMAT, OWNER_PROFILE_VERSION } from '@/lib/asset-package/owner-profile';
import { toImportReportResponse } from '@/lib/asset-package/import-report';
import { ZIP_LIMITS } from '@/lib/asset-package/zip';
import {
  exportOwnerProfilePackage,
  getOwnerProfileInventory,
  importOwnerProfilePackage,
} from '@/lib/repo/owner-profile-package';

/**
 * P11.6 作者个人资料包：独立于项目资产包的第二个入口。
 *
 * GET  —— 导出 v2 作者包：全局偏好、思想关系、确认事件引用，以及每日记录/关联/活动/派生/周回顾；
 *         绝不包含 LLM Key / 知识源凭证 / cookie / session / 备份密钥。
 * GET ?summary=1 —— 只看「包里会有什么」，不下载文件。
 * POST —— 导入；默认只接受空账号（不覆盖已有数据），
 *         带 x-profile-import-authorized: 1 才进入合并模式，冲突逐条写报告。
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const url = new URL(request.url);
  if (url.searchParams.get('summary') === '1') {
    const inventory = await getOwnerProfileInventory(ownerId);
    return NextResponse.json({
      format: OWNER_PROFILE_FORMAT,
      version: OWNER_PROFILE_VERSION,
      kind: 'owner-profile',
      inventory,
      /** 明确列出不夹带的东西，避免误以为能把 Key 一起搬家 */
      excluded: ['LLM Key 与模型配置', '知识源凭证与 cookie', '会话/备份加密密钥', '项目作用域偏好与项目数据'],
      protection: {
        credentialFree: true,
        projectScopedExcluded: true,
        confirmationEventsAreReferencesOnly: true,
      },
    });
  }
  const { archive, summary, protection } = await exportOwnerProfilePackage(ownerId);
  return new Response(new Uint8Array(archive), {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="wengao-owner-profile-v${OWNER_PROFILE_VERSION}.zip"`,
      'cache-control': 'no-store',
      'x-profile-format': OWNER_PROFILE_FORMAT,
      'x-profile-version': String(OWNER_PROFILE_VERSION),
      'x-profile-preferences': String(summary.preferenceCount),
      'x-profile-relations': String(summary.relationCount),
      'x-profile-protection': protection.credentialFree ? 'credential-free' : 'unknown',
    },
  });
}

export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const buf = Buffer.from(await request.arrayBuffer());
  if (buf.length > ZIP_LIMITS.maxArchiveBytes) {
    return NextResponse.json({ error: '作者资料包过大' }, { status: 413 });
  }
  const authorized = request.headers.get('x-profile-import-authorized') === '1';
  const result = await importOwnerProfilePackage(ownerId, buf, { authorized });
  if (!result.ok) return NextResponse.json({ error: result.reason }, { status: 400 });
  return NextResponse.json({
    ok: true,
    imported: result.imported,
    packageSummary: result.summary,
    ...toImportReportResponse(result.report),
  });
}
