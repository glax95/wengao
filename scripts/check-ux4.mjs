/**
 * UX-4 专项回归：真调草稿采纳纯函数 + 静态断言编辑器呈现与保存契约。
 * 覆盖：①草稿只追加不覆盖（含空白/已有正文/空草稿）；②专注模式进出与快捷键；
 *      ③正文行宽/字号/行高走令牌；④草稿判据与来源 trace 展示；⑤门禁减扰但失败数可见；
 *      ⑥saveChapterAction 契约未改。
 * 纯函数直调 + 源码断言，不依赖外部服务。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

register('./ts-test-loader.mjs', import.meta.url);
const { appendDraftToBody } = await import('../lib/editor-draft.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

try {
  // ---------- 1. 采纳只追加不覆盖 ----------
  assert(appendDraftToBody('', 'AI 草稿') === 'AI 草稿', '空正文采纳后即草稿');
  const original = '作者已写的第一段。';
  const merged = appendDraftToBody(original, 'AI 补的一段');
  assert(merged.startsWith(original), '已有正文原文保留在最前，未被覆盖');
  assert(merged.includes('\n\nAI 补的一段'), '草稿追加到末尾且空一行');
  assert(appendDraftToBody(original, '   ') === original, '空草稿不改变正文');
  ok('草稿采纳：只追加不覆盖，空值边界正确');

  // ---------- 2-6. 静态断言 ----------
  const editor = readFileSync(path.resolve('components/features/ChapterEditor.tsx'), 'utf8');
  const page = readFileSync(path.resolve('app/studio/[id]/chapter/[chapterId]/page.tsx'), 'utf8');
  const css = readFileSync(path.resolve('app/globals.css'), 'utf8');
  const actions = readFileSync(path.resolve('app/studio/actions.ts'), 'utf8');

  assert(/focusMode/.test(editor) && /workspace-focus/.test(editor), '专注模式状态与类名存在');
  assert(/退出专注/.test(editor) && /aria-pressed/.test(editor), '专注模式可退出且有可访问状态');
  assert(/shiftKey/.test(editor) && /=== 'f'/.test(editor), 'Ctrl/Cmd+Shift+F 快捷键切换专注');
  assert(/!focusMode &&/.test(editor), '专注态隐藏两侧栏');
  const draftsRepo = readFileSync(path.resolve('lib/repo/drafts.ts'), 'utf8');
  // UX-7.3：采纳改走服务端 action + 仓储复用同一「非覆盖」纯函数，并持久化幂等；
  // 编辑器不再直接改正文，避免重复追加。
  assert(/appendDraftToBody/.test(draftsRepo), '采纳在服务端走「非覆盖」纯函数');
  assert(/adoptDraftAction\(/.test(editor) && !/appendDraftToBody/.test(editor), '编辑器不直接改正文，采纳走服务端幂等');
  assert(/已采纳|已追加到正文/.test(editor), '采纳后有反馈，防重复采纳');
  assert(/<details>/.test(editor), '草稿与门禁可展开对比，默认收起减扰');
  assert(/追加到正文末尾，不覆盖/.test(editor), '编辑器明示非覆盖承诺');

  assert(/agentRole === 'writing-editor' && m.trace.length > 0/.test(page), '章节页复用工作台草稿判据（带 trace）');
  assert(/drafts={drafts}/.test(page), '草稿传入编辑器');
  assert(/max-width: var\(--measure\)/.test(css), '正文行宽走 --measure 令牌');
  assert(/font-size: var\(--fs-lg\)/.test(css) && /line-height: var\(--lh-reading\)/.test(css), '正文17px/行高1.8走令牌');
  assert(/workspace-focus/.test(css) && /grid-template-columns:\s*minmax\(0,\s*1fr\)/.test(css), '专注态单栏布局');

  assert(/export async function saveChapterAction\(/.test(actions), '保存 action 契约未改');
  assert(/chapterPatchSchema.safeParse/.test(actions), '保存仍走 Zod 校验');
  assert(!/delete .*chapter|drop .*chapter/i.test(editor + page), '编辑器不删章节数据');
  ok('专注模式/行宽令牌/草稿判据/门禁减扰/保存契约');

  console.log('=== UX-4 专项回归全部通过 ===');
} catch {
  // assert 已打印 FAIL 并置 exitCode
}
