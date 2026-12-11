/**
 * UX-7.4 顶部信息压缩与思想区渐进展示回归（静态接线断言）。
 *
 * 验证：工作台项目名只出现一次；主流程仪器标签（WENGAO/CHAT/WORKSPACE/FRAMEWORK 等）
 * 从用户可见界面移除；导航与工作区按钮不再普遍套等宽字体；思想区默认只展开核心观点，
 * 其他分组折叠且带数量；来源/状态/确认入口仍保留可查；立项提醒折叠但不隐藏。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

function ok(label) { console.log(`PASS: ${label}`); }
function assert(cond, msg) {
  if (!cond) { console.error(`FAIL: ${msg}`); process.exitCode = 1; throw new Error(msg); }
}

const read = (p) => readFileSync(path.resolve(p), 'utf8');
const layout = read('app/studio/[id]/layout.tsx');
const page = read('app/studio/[id]/workbench/page.tsx');
const panel = read('components/features/WorkPanel.tsx');
const chat = read('components/features/ChatWorkspace.tsx');
const header = read('components/layout/Header.tsx');
const footer = read('components/layout/Footer.tsx');

// 1) 标题唯一：布局有且仅有一个 h1，工作台不再渲染第二个项目标题。
assert((layout.match(/<h1\b/g) ?? []).length === 1, '布局只有一个 h1 项目标题');
assert(!/<h2[^>]*>\{project\.title\}/.test(page) && !/inst-section-head/.test(page), '工作台无重复项目大标题');
assert(!/inst-topbar/.test(layout), '项目布局移除仪器顶栏');
assert(!/WENGAO \/|FRAMEWORK \//.test(layout), '布局无 WENGAO/FRAMEWORK 仪器标签');
assert(/project\.title/.test(layout) && /project\.premise/.test(layout), '标题与命题仍在（合并为一行）');
ok('工作台标题唯一、顶部压缩为轻量工作栏');

// 2) 主流程仪器标签清理（明确点名的英文内部标签）。
for (const [file, name] of [[chat, 'ChatWorkspace'], [panel, 'WorkPanel'], [page, 'workbench']]) {
  assert(!/CHAT \/|WORKSPACE \/|CRITIC \//.test(file), `${name} 无 CHAT/WORKSPACE/CRITIC 仪器标签`);
}
assert(/和主编聊聊/.test(chat), '对话区用自然中文标题');
assert(/想到了什么/.test(panel), '工作区用自然中文标题');
assert(!/WENGAO \/|0[123] 预|0[123] 它/.test(header + footer), '全站页头页脚无英文仪器标签与旧阶段编号');
assert(/写作标准|关于问稿/.test(header) && /无依据不落库/.test(footer), '页头页脚用自然中文且保留三条纪律');
ok('主流程与全站页头页脚仪器标签改为自然中文');

// 3) 导航与主要按钮不普遍套等宽字体。
assert(!/fontFamily: 'var\(--font-mono\)'/.test(panel), '工作区切换按钮不用等宽字体');
assert(!/className="mono"/.test(chat), '对话区主按钮不用等宽字体');
ok('主按钮与导航去掉等宽字体');

// 4) 思想区渐进展示：默认只展开核心观点，其他折叠带数量；展开态本地持有不跳动。
assert(/DEFAULT_OPEN_GROUPS = new Set\(\['claim'\]\)/.test(panel), '默认只展开核心观点分组');
assert(/open=\{openGroups\.has\(group\)\}/.test(panel), '展开态由本地 state 控制');
assert(/onToggle=/.test(panel) && /setOpenGroups/.test(panel), '用户展开/收起被持久在本地，重渲染不回弹');
assert(/\(\{groupIdeas\.length\}\)/.test(panel), '分组标题显示数量');
assert(/还没有观点卡/.test(panel) && /思想教练会自动记下来/.test(panel), '空状态解释如何产生内容');
ok('思想区默认收敛，展开态稳定，空状态有引导');

// 5) 来源/状态/确认入口仍可查，未隐藏关键信息。
assert(/sourceLabel\(idea\.source\)/.test(panel) && /STATUS_LABELS\[status\]/.test(panel), '来源与状态仍展示');
assert(/confirmIdeaAction/.test(panel) && /确认/.test(panel), '就地确认入口仍在');
assert(/IdeaProvenance/.test(panel), '出处与反证详情仍在');
ok('来源/状态/确认/出处均可查，未因压缩丢失');

// 6) 立项提醒折叠但不隐藏；保存失败类信息不被隐藏（失败入口在编辑器，另测）。
assert(/<details className="small muted">/.test(page) && /立项资料还缺/.test(page), '立项缺项提醒折叠为可展开');
assert(/去补齐/.test(page), '折叠提醒内仍给补齐入口');
ok('完善提醒折叠但保留入口');

console.log('check:ux7-density 全部通过');
