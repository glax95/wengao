import { NextResponse } from 'next/server';
import { requireOwnerId } from '@/lib/auth/session';
import { getBookForExport } from '@/lib/repo/writing';
import { listEnabledRules, listRuleJudgments } from '@/lib/repo/rules';
import { auditBook, auditSummary } from '@/lib/standard/audit';
import { checkChapter } from '@/lib/standard/gates';
import { makeStandardBlock } from '@/lib/standard/rules';
import { formatChineseDate } from '@/lib/format';

/** 章内小节降一级：章标题占 ##，小节顺延成 ###，否则目录层级会平掉。 */
function demoteHeadings(body: string): string {
  return body
    .split('\n')
    .map((line) => (/^#{2,5}\s+/.test(line) ? `#${line}` : line))
    .join('\n');
}

/**
 * 导出 Markdown。
 *
 * 只拼装作者已经写下的字：标题、要点、正文、删除缺口。
 * 不补一句过渡、不生成摘要——导出的是稿子，不是稿子的替代品。
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ownerId = await requireOwnerId();
  const book = await getBookForExport(ownerId, id);
  if (!book) {
    return NextResponse.json({ error: '找不到这本稿子' }, { status: 404 });
  }

  const { project, chapters } = book;
  const rules = await listEnabledRules(ownerId, id);
  const judgments = await listRuleJudgments(ownerId, id);
  const auditItems = auditBook(project, chapters, rules, judgments);
  const passed = auditItems.filter((item) => item.pass).length;

  const lines: string[] = [];
  lines.push(`# ${project.title}`, '');

  if (project.premise) lines.push(`> 命题：${project.premise}`, '');
  if (project.reader) lines.push(`> 读者：${project.reader}`, '');
  if (project.promise) lines.push(`> 承诺：${project.promise}`, '');
  if (project.frameworkName) {
    const parts = project.frameworkParts.filter((p) => p.trim());
    lines.push(
      `> 框架：「${project.frameworkName}」${parts.length ? `（${parts.join(' / ')}）` : ''}`,
      '',
    );
  }
  if (project.boundary) lines.push(`> 边界：${project.boundary}`, '');

  lines.push('---', '');

  for (const chapter of chapters) {
    const report = checkChapter(
      {
        claim: chapter.claim,
        body: chapter.body,
        isFirstChapter: chapter.idx === 1,
        frameworkName: project.frameworkName,
      },
      rules,
    );
    lines.push(`## 第 ${chapter.idx} 章 ${chapter.title || '（未命名）'}`, '');
    lines.push(`> 本章要点：${chapter.claim || '（未写）'}`, '');
    if (chapter.gap) lines.push(`> 删除缺口：${chapter.gap}`, '');
    lines.push(
      `> 门禁：${report.ready ? '全过' : `${report.failCount} 项未过`} · ${report.hanCount} 字 · ${report.headings.length} 个小节`,
      '',
    );
    lines.push(demoteHeadings(chapter.body.trim()), '');
  }

  lines.push('---', '');
  // 附上这本书实际启用的规则，导出物自己就带判定依据，不靠外部八条常量。
  if (rules.length > 0) lines.push(makeStandardBlock(rules), '');
  lines.push(`审校：${auditSummary(auditItems, rules)}（${passed} / ${auditItems.length}）`, '');
  lines.push(`导出时间：${formatChineseDate(new Date())}`, '');
  lines.push('本文件由「问稿」导出。正文均可追溯到作者观点或素材，规则判定见上文。', '');

  const markdown = lines.join('\n');
  const filename = encodeURIComponent(`${project.title}-${formatChineseDate(new Date())}.md`);

  return new NextResponse(markdown, {
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': `attachment; filename*=UTF-8''${filename}`,
      'Cache-Control': 'no-store',
    },
  });
}
