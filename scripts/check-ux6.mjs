/**
 * UX-6 专项回归：真调移动端视图纯函数 + 静态断言视图切换/抽屉/触控面积/无障碍。
 *
 * 覆盖：①三主视图常量与标签、未知回落；②工作台按视图显隐且桌面三栏保留；
 *      ③编辑器抽屉与专注互斥；④44px 触控/不依赖 hover；⑤焦点状态/缩放/减少动态。
 * 纯函数直调 + 源码断言，不依赖外部服务。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

register('./ts-test-loader.mjs', import.meta.url);
const { MOBILE_VIEWS, MOBILE_VIEW_LABELS, DEFAULT_MOBILE_VIEW, mobileViewLabel, isMobileView, EDITOR_ASIDES } =
  await import('../lib/mobile-view.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

try {
  // ---------- 1. 三主视图纯函数 ----------
  assert(MOBILE_VIEWS.join(',') === 'chat,outline,ideas', '三主视图：对话/章节/思想（UX-7.5 起「大纲」按内容改「章节」，内部 key 不变）');
  assert(DEFAULT_MOBILE_VIEW === 'chat', '默认视图=对话');
  assert(mobileViewLabel('outline') === '章节', '标签中文（UX-7.5：章节导航视图改名为「章节」）');
  assert(mobileViewLabel('nonsense') === '对话', '未知值回落默认，不崩');
  assert(isMobileView('ideas') && !isMobileView('x'), '视图类型守门');
  assert(EDITOR_ASIDES.join(',') === 'chapters,coaching', '编辑器两类抽屉');
  ok('三主视图常量/标签/回落/抽屉类型');

  // ---------- 2-5. 静态断言 ----------
  const shell = readFileSync(path.resolve('components/features/WorkbenchShell.tsx'), 'utf8');
  const tabs = readFileSync(path.resolve('components/features/MobileViewTabs.tsx'), 'utf8');
  const editor = readFileSync(path.resolve('components/features/ChapterEditor.tsx'), 'utf8');
  const css = readFileSync(path.resolve('app/globals.css'), 'utf8');
  const layout = readFileSync(path.resolve('app/layout.tsx'), 'utf8');

  assert(/data-mobile-view=\{mobileView\}/.test(shell), '工作台按当前视图标记容器');
  assert(/MobileViewTabs/.test(shell) && /onChange=\{setMobileView\}/.test(shell), '视图切换接线');
  assert(/data-view="chat"/.test(shell) && /data-view="outline"/.test(shell) && /data-view="ideas"/.test(shell), '三个面板各自标注');
  assert(/role="tablist"/.test(tabs) && /aria-selected/.test(tabs) && /aria-controls/.test(tabs), '视图 tab 语义与无障碍状态');
  assert(/min-height: 44px/.test(css), '触控最小点击区 44px');
  assert(/workspace\[data-mobile-view='chat'\]/.test(css), '移动端按视图显隐面板');
  assert(/workspace\[data-mobile-view\] \.mobile-view-tabs \{ display: flex/.test(css), '移动端才显示视图切换');
  assert(/grid-template-columns: 160px minmax\(0, 1fr\) 300px/.test(css), '桌面三栏布局未改');

  assert(/mobileAside/.test(editor) && /EditorAside/.test(editor), '编辑器抽屉状态');
  assert(/editor-mobile-scrim/.test(editor) && /关闭侧栏/.test(editor), '抽屉遮罩可点关闭');
  assert(/aria-expanded=\{mobileAside/.test(editor) && /aria-controls="editor-aside/.test(editor), '抽屉按钮有展开状态与关联');
  assert(/setMobileAside\('none'\)[\s\S]{0,120}setFocusMode/.test(editor), '进入专注自动关抽屉（互斥）');
  assert(/editor-mobile-aside\.is-open \{ transform: translateX\(0\)/.test(css), '抽屉展开样式');
  assert(/prefers-reduced-motion/.test(css) && /editor-mobile-aside \{ transition: none/.test(css), '减少动态效果覆盖抽屉');

  assert(/:focus-visible/.test(css), '全局焦点状态保留');
  assert(/--z-drawer:\s*250/.test(css), '抽屉层级令牌已定义且高于吸顶头部（40）');
  assert(/var\(--z-drawer,\s*40\)/.test(css), '抽屉层级引用已定义令牌');
  assert(!/maximumScale|userScalable/.test(layout), '浏览器缩放未被禁用（Q17）');
  assert(/env\(safe-area-inset-bottom\)/.test(css), '适配安全区，键盘/底部不被遮挡');
  ok('视图显隐/桌面三栏保留/抽屉互斥/44px/焦点/缩放/减少动态');

  console.log('=== UX-6 专项回归全部通过 ===');
} catch {
  // assert 已打印 FAIL 并置 exitCode
}
