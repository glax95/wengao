# 问稿 UI/UX 2.0 · UX-6 移动端与可访问性方案

> 文档定位：UX-6「先设计、后实现」的设计交付物。依据 UI/UX 2.0 规范 §9/§10、UX-1（`docs/11`）令牌、UX-4（`docs/14`）编辑器成果。
> 交付边界：**本阶段只做本地版，不部署公网**（REQ-003）。业务层（表 / API / 六 Agent / 三条纪律）全程不动。
> 状态：**方案定稿且已实现**（2026-12-12）。验收见 §6；真实浏览器桌面/手机截图受本机屏幕录制权限限制未做，如实标注不冒充通过。

---

## 1. 本阶段目标（规范 UX-6 验收）

> 移动端能完成新建、对话、查看观点、查看大纲、编辑章节和审校等核心任务；不能只以「页面没有横向溢出」作为响应式验收标准。

拆成五件事：
1. **移动端三主视图切换**：对话/当前任务（默认）、大纲/章节、思想/素材，三个可切换主视图，不是三栏堆叠。
2. **编辑器移动适配**：稿纸独立可专注，键盘弹出时输入区与必要工具不被遮挡；章节列表改为可切换入口。
3. **侧栏抽屉**：工作台左右栏在移动端收进抽屉/独立视图；规则页「更多工具」保持可用。
4. **触屏交互规范**：主要操作单手可及，按钮足够点击面积，关键操作不依赖 hover。
5. **可访问性**：焦点状态、对比度、浏览器缩放（Q17 已恢复）、减少动态效果逐项核实。

---

## 2. 现状事实（逐行核实）

| 能力 | 现状 | 位置 |
|---|---|---|
| 三栏工作区 | `.workspace` = 160px / 1fr / 300px；`@media ≤980px` 已塌成单列并纵向堆叠 | `app/globals.css:1096-1131` |
| 工作台外壳 | 左章节 rail + 中 `ChatWorkspace` + 右 `WorkPanel`，纯 CSS 堆叠无视图切换 | `WorkbenchShell.tsx:51-97` |
| 五阶段导航 | `.stage-nav` 桌面横排；移动端有折叠样式但无独立主视图 | `StageNav.tsx`、`globals.css:922-1017` |
| 编辑器 | focus 模式隐藏左右栏；`@media ≤900/560` 有兼容样式但稿纸与抽屉未分视图 | `ChapterEditor.tsx:142-179`、`globals.css:1688-1820` |
| 焦点 | 全局 `:focus-visible` 2px 实线 | `globals.css:192` |
| 动态 | `prefers-reduced-motion` 已覆盖 rise/dot/meter 与 transition | `globals.css:1822-1836` |
| 缩放 | `viewport` 仅 `width=device-width, initialScale=1`，Q17 已移除禁缩放参数 | `app/layout.tsx:39-51` |
| 触控面积 | 桌面 `.btn` 无统一 min-height，移动端个别小按钮 <44px | `globals.css` |

结论：移动端不是「把三栏压缩成一列」就够；需要在 `WorkbenchShell` 加一层视图切换（纯客户端状态），编辑器加移动抽屉，CSS 补齐触控面积与焦点，不动任何业务数据与 API。

---

## 3. 设计决策（UX-6）

### 3.1 移动端三主视图（客户端状态，不动后端）

新增 client 组件 `MobileViewTabs.tsx` + 纯函数 `lib/mobile-view.ts`：
- 三视图 `chat / outline / ideas`，默认 `chat`（对话/当前任务）。
- `mobileViewLabel(view)`、`MOBILE_VIEWS` 常量供标签与断言共用。
- `WorkbenchShell` 加 `mobileView` 状态：桌面（>900px）用 CSS 保持三栏不动；移动端（≤900px）按 `data-view` 只显示当前视图对应的面板，并渲染 `MobileViewTabs`。
- 左 rail 映射为「大纲/章节」视图（含章节列表与工具入口），中 `ChatWorkspace` 映射为「对话」视图，右 `WorkPanel` 映射为「思想/素材」视图。三视图彼此独立滚动，互不干扰。

### 3.2 编辑器移动适配与侧栏抽屉

`ChapterEditor` 加 `mobileAside` 状态（`chapters / coaching / none`，默认 `none`）：
- 移动端稿纸独占主区；顶部加「章节」「朱批」两个抽屉按钮，点击展开对应侧栏为覆盖式抽屉，点遮罩或按钮关闭。
- focus 模式与移动端抽屉互斥：进入专注自动关抽屉；抽屉打开时保留稿纸滚动独立。
- 键盘弹出时稿纸 textarea 仍可滚动，工具栏 sticky 不遮挡输入。

### 3.3 触屏与可访问性规范（CSS）

- 移动端按钮最小点击面积 44×44px（`.btn` / `.stage-item` / `[role=tab]`），工具入口同理。
- 关键操作不藏 hover：`.stage-nav-more` 的「更多工具」在移动端常驻可见。
- 焦点：保留全局 `:focus-visible`，为三视图 tab 与抽屉按钮补 `aria-selected` / `aria-expanded` / `aria-controls`。
- 对比度：复用 UX-1 `--ui-*` 令牌（暖色编辑部 Light/Dark 已达标），不新造颜色。
- 缩放：Q17 已恢复，回归断言 `layout.tsx` 无 `maximumScale` / `userScalable`。
- 减少动态：保留 `@media prefers-reduced-motion`，新抽屉动画在该模式下禁用。

### 3.4 不改的东西

- 工作台三栏在桌面端布局与交互完全不变；API / Server Action / 六 Agent 契约不变。
- 审校判定、草稿采纳非覆盖、思想对象确认等已实现行为不变。

---

## 4. 关键取舍与边界

- **视图切换只在移动端生效**：用同一份 DOM，CSS 控制显隐，避免两套渲染分叉；桌面仍三栏。
- **抽屉不另造数据**：侧栏内容与桌面同源，仅改变呈现方式；关闭抽屉不丢状态。
- **触控面积不牺牲信息密度**：桌面不变，仅移动端放大点击区；文字仍可读。
- **无障碍靠语义不靠颜色**：状态同时有文字与 `aria-*`。

---

## 5. 验证标准

- 执行器局部快测：`npm run check:ux6`（真调 `mobileViewLabel` / `MOBILE_VIEWS` 纯函数 + 静态断言三视图/抽屉/44px/焦点/缩放/减少动态）+ `npm run check:ux3`、`npm run check:ux4`（既有工作台/编辑器回归不退化）。
- 合并前全量门禁：`npm run typecheck`、`npm run check`、`npm run build`。

---

## 6. 实现与验收记录

- 新增：`lib/mobile-view.ts`、`components/features/MobileViewTabs.tsx`、`scripts/check-ux6.mjs`。
- 改动：`components/features/WorkbenchShell.tsx`、`components/features/ChapterEditor.tsx`、`app/globals.css`、`package.json`。
- 验收（2026-12-12）：`check:ux6` / `check:ux3` / `check:ux4` / `typecheck` / `check` / `build` 全通过；详见当日工作日志。
- 真实浏览器桌面/手机任务测试：本机屏幕录制权限未授予，未做，不冒充通过；规范 §11 的完整任务验收待有设备权限环境补做。
