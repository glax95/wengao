/**
 * UX-7.5 移动端交互与可访问性回归（纯函数 + 静态接线断言）。
 *
 * 验证：三视图命名与内容一致（「大纲」实为章节导航 → 改「章节」）；完整 Tab 键盘语义
 * （roving tabindex、方向键/Home/End、tabpanel 关联）；抽屉焦点进入/陷阱/Escape/焦点返回/滚动恢复；
 * 44px 触控、浏览器缩放未禁、移动端无横向溢出样式兜底。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';

register('./ts-test-loader.mjs', import.meta.url);
const {
  MOBILE_VIEWS, MOBILE_VIEW_LABELS, DEFAULT_MOBILE_VIEW, mobileViewLabel, isMobileView,
} = await import('../lib/mobile-view.ts');

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}
const read = (p) => readFileSync(path.resolve(p), 'utf8');

// 1) 三视图命名与内容对应。
assert(MOBILE_VIEWS.join(',') === 'chat,outline,ideas', '三视图：对话/章节/思想');
assert(mobileViewLabel('outline') === '章节', '章节视图名称与实际内容（章节导航）一致');
assert(MOBILE_VIEW_LABELS.chat.label === '对话' && MOBILE_VIEW_LABELS.ideas.label === '思想', '对话/思想视图命名');
assert(DEFAULT_MOBILE_VIEW === 'chat', '默认视图=对话');
assert(isMobileView('ideas') && !isMobileView('x'), '视图类型守门，未知值回落不崩');
ok('三视图命名与内容一致，默认对话，未知值安全回落');

// 2) 完整 Tab 键盘语义。
const tabs = read('components/features/MobileViewTabs.tsx');
const shell = read('components/features/WorkbenchShell.tsx');
assert(/role="tablist"/.test(tabs), 'tablist 语义');
assert(/role="tab"/.test(tabs) && /aria-selected=\{selected\}/.test(tabs), 'tab 与选中状态');
assert(/tabIndex=\{selected \? 0 : -1\}/.test(tabs), 'roving tabindex：只有当前 tab 可聚焦');
assert(/ArrowRight/.test(tabs) && /ArrowLeft/.test(tabs) && /Home/.test(tabs) && /End/.test(tabs), '方向键 + Home/End 切换');
assert(/id={`mobile-tab-\$\{key\}`}/.test(tabs), 'tab 有稳定 id 供 tabpanel 关联');
assert(/tabRefs.current\[target\]\?\.focus\(\)/.test(tabs), '切换后把焦点移到目标 tab');
for (const key of ['chat', 'outline', 'ideas']) {
  assert(
    new RegExp(`id="mobile-panel-${key}"[\\s\\S]{0,120}role="tabpanel"[\\s\\S]{0,80}aria-labelledby="mobile-tab-${key}"`).test(shell),
    `${key} 面板有 role=tabpanel 且与 tab 关联`,
  );
}
ok('Tab 键盘交互完整，三个 tabpanel 均正确关联');

// 3) 抽屉焦点与键盘。
const drawer = read('lib/use-drawer-focus.ts');
const editor = read('components/features/ChapterEditor.tsx');
assert(/querySelector<HTMLElement>\(FOCUSABLE\)/.test(drawer) && /first\?\.focus\(\)/.test(drawer), '打开时焦点移入抽屉');
assert(/event.key === 'Escape'/.test(drawer) && /onClose\(\)/.test(drawer), 'Escape 关闭抽屉');
assert(/event.key !== 'Tab'/.test(drawer) && /firstItem\.focus\(\)/.test(drawer) && /lastItem\.focus\(\)/.test(drawer), 'Tab 焦点陷阱');
assert(/triggerRef.current\?\.focus\(\)/.test(drawer), '关闭后焦点返回触发按钮');
assert(/window.scrollTo\(\{ top: scrollY.current \}\)/.test(drawer), '关闭后恢复滚动位置');
assert(/useDrawerFocus\(/.test(editor) && /chaptersPanelRef/.test(editor) && /coachingPanelRef/.test(editor), '编辑器两个抽屉均接入焦点管理');
assert(/aria-expanded=\{mobileAside/.test(editor) && /aria-controls="editor-aside/.test(editor), '抽屉按钮有可达性状态');
assert(/editor-mobile-scrim/.test(editor) && /关闭侧栏/.test(editor), '遮罩可点关闭且有可访问名');
ok('抽屉焦点进入/陷阱/Escape/焦点返回/滚动恢复齐全');

// 4) 触控目标、缩放、横向溢出兜底。
const css = read('app/globals.css');
const layout = read('app/layout.tsx');
assert(/min-height: 44px/.test(css), '触控目标最小 44px');
assert(!/maximumScale:\s*1/.test(layout) && !/userScalable:\s*false/.test(layout), '浏览器缩放未被禁用');
assert(/width: 'device-width'/.test(layout), 'viewport 使用 device-width');
assert(/workspace\[data-mobile-view='chat'\]/.test(css), '移动端按视图显隐，避免三栏同时挤出溢出');
assert(/prefers-reduced-motion/.test(css), '减少动态偏好被尊重');
// UX-7.6 真实浏览器走查发现 390px 五阶段导航溢出（stage-nav-main 566px），已修：
assert(/@media \(max-width: 520px\)/.test(css) && /\.stage-nav-main \{[^}]*min-width: 0/.test(css), '窄屏阶段导航可收缩不溢出');
assert(/\.stage-item\[data-active='true'\] \{ box-shadow: inset 0 -2px 0/.test(css), '当前阶段加下划线，不只靠颜色区分');
assert(/\.stage-hint \{ display: none; \}/.test(css), '窄屏隐藏阶段提示文字换空间');
ok('44px 触控、缩放正常、视图显隐、窄屏阶段导航不溢出与减少动态均在');

console.log('check:ux7-mobile 全部通过');
