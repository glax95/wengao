import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { generateGrowthReport } from '@/lib/p15/growth';
import { getLatestGrowthReport, saveGrowthReport, visibleDimensions } from '@/lib/repo/growth-reports';
import { isValidLocalDate } from '@/lib/p13/shared';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 读取成长报告：返回可见维度（已隐藏的不下发），附来源类型与计算方式。 */
export async function GET(request: Request) {
  const ownerId = await requireOwnerId();
  const url = new URL(request.url);
  const from = url.searchParams.get('from') ?? '';
  const to = url.searchParams.get('to') ?? '';
  if (!isValidLocalDate(from) || !isValidLocalDate(to) || from > to) {
    return NextResponse.json({ error: '时间范围不合法' }, { status: 400 });
  }
  const report = await getLatestGrowthReport(ownerId, from, to);
  if (!report) return NextResponse.json({ report: null });
  return NextResponse.json({
    report: {
      id: report.id,
      periodFrom: report.periodFrom,
      periodTo: report.periodTo,
      sourceKind: report.sourceKind,
      hiddenDimensions: report.hiddenDimensions,
      createdAt: report.createdAt,
    },
    dimensions: visibleDimensions(report),
  });
}

/** 生成成长报告：对比两段真实记录，只呈现可观察变化，不给总分。 */
export async function POST(request: Request) {
  const ownerId = await requireOwnerId();
  const raw: unknown = await request.json().catch(() => null);
  const b = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const from = typeof b.from === 'string' ? b.from : '';
  const to = typeof b.to === 'string' ? b.to : '';
  const compareFrom = typeof b.compareFrom === 'string' ? b.compareFrom : '';
  const compareTo = typeof b.compareTo === 'string' ? b.compareTo : '';
  if (![from, to, compareFrom, compareTo].every((v) => isValidLocalDate(v)) || from > to || compareFrom > compareTo) {
    return NextResponse.json({ error: '时间范围不合法' }, { status: 400 });
  }
  const generated = await generateGrowthReport({
    ownerId, periodFrom: from, periodTo: to, compareFrom, compareTo,
    sourceKind: 'system',
  });
  if (generated.dimensions.length === 0) {
    return NextResponse.json({ error: generated.reason, degraded: true }, { status: 200 });
  }
  const saved = await saveGrowthReport({
    ownerId,
    periodFrom: from,
    periodTo: to,
    sourceKind: 'system',
    dimensions: generated.dimensions,
    sourceFingerprint: generated.fingerprint,
  });
  return NextResponse.json({
    report: saved.report,
    dimensions: visibleDimensions(saved.report),
    reused: saved.reused,
  }, { status: saved.reused ? 200 : 201 });
}
