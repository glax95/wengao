import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import {
  buildOutputExport,
  outputExportToMarkdown,
  WritingOutputAccessError,
} from '@/lib/repo/writing-outputs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 只导出输出物 JSON/Markdown；不走资产包 v1 的服务，也不带任何凭证。 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const ownerId = await requireOwnerId();
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: 'id 格式不正确' }, { status: 400 });
  const format = new URL(request.url).searchParams.get('format') ?? 'json';
  try {
    const payload = await buildOutputExport(ownerId, id);
    if (format === 'md' || format === 'markdown') {
      return new NextResponse(outputExportToMarkdown(payload), {
        headers: {
          'content-type': 'text/markdown; charset=utf-8',
          'content-disposition': `attachment; filename="output-${id}.md"`,
        },
      });
    }
    return NextResponse.json(payload, {
      headers: { 'content-disposition': `attachment; filename="output-${id}.json"` },
    });
  } catch (error) {
    if (error instanceof WritingOutputAccessError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    throw error;
  }
}
