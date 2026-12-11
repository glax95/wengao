# 问稿 UI/UX 2.0 · UX-2 工作台与新手体验方案

> 文档定位：UX-2「先设计、后实现」的设计交付物。依据 UI/UX 2.0 规范 §4.1/§3.3/§5.2/§5.3、UX-0 定稿（`docs/10`）、Q16=全部收敛 与 Q17=恢复缩放 的拍板结果。
> Q16 拍板：新建/重进统一落工作台；辅助工具收进「更多工具 + 上下文入口」；项目内改五阶段条。
> 交付边界：**本阶段只做本地版，不部署公网**（REQ-003，2026-12-12 用户拍板）。
> 状态：**方案定稿且 §6.1 已实现**（2026-12-12）。验收见 §7；真实浏览器截图受本机屏幕录制权限限制未做，如实标注不冒充通过。

---

## 1. 本阶段目标（规范 UX-2 验收）

> 从新建项目到表达第一个想法，不需要用户先理解「立项、访谈、规则、章纲」等内部模块名称。

拆成四件事：
1. **新建自然语言开场**：`/studio/new` 不再是「填工作名」，而是问一句「你现在最想写什么？」+ 三个低门槛入口，用户输入的第一句话直接进工作台对话。
2. **五阶段条替代 10 项平级 Tab**：项目内导航从「概览/立项/访谈/章纲/知识库/规则/审校/交付/增长/DNA」10 项，改成 `构思 → 结构 → 写作 → 审校 → 交付` 五阶段；辅助工具收进「更多工具」。
3. **落点统一**：新建项目后与从作品列表重新进入，都落 `/studio/[id]/workbench`。
4. **状态反馈文字化**：工作台顶部明确当前阶段、当前任务、保存状态、AI 状态，不只用图标/颜色。

---

## 2. 现状事实（逐行核实，不臆断）

| 事实 | 代码位置 | 含义 |
|---|---|---|
| 新建页只收「工作名」 | `app/studio/new/page.tsx:43-67` | 表单只有 `title` 一个字段，默认「未命名稿子」；创建后无首句想法 |
| 新建落工作台 | `app/studio/actions.ts:88` `redirect('/studio/${id}/workbench')` | 已符合 Q16 一半 |
| 列表重进落概览 | `app/studio/page.tsx:80` `href='/studio/${id}'` | 与新建落点不一致（DEBT-019） |
| 项目内 10 项平级 Tab | `components/features/StageTabs.tsx:6-17` | 概览/立项/访谈/章纲/知识库/规则/审校/交付/增长/DNA |
| 工作台 rail 又一套导航 | `components/features/WorkbenchShell.tsx:53-83` | 概览/工作台/章节 + 知识库/规则库/导出/增长中心/DNA 快捷入口 |
| 驾驶等级直接暴露 L0–L4 | `components/features/DriveControl.tsx:34-52` | `DRIVE / 驾驶等级` + L0–L4 按钮，内部术语直接给用户（规范 §8 禁止） |
| AI 状态已有文字 | `components/features/ChatWorkspace.tsx:120-126` | `角色协作中…` / `主编接话，专业角色在后台协作` |
| 保存状态缺失 | 工作台无保存状态行 | 规范要求「保存中/已保存/未保存」文字 |
| 消息可写入 | `lib/repo/conversation.ts:61` `appendMessage` | role/source/content/agentRole/trace 均可填，可写首句作为 user 消息 |
| 驾驶等级映射已备 | `lib/agent/types.ts:17-22` `DRIVE_LEVEL_LABELS` | L0 纯手动…L4 完全自动 |

---

## 3. 设计决策（UX-2）

### 3.1 新建自然语言开场（不推倒立项）

- `/studio/new` 主标题改为「你现在最想写什么？」，输入框从「工作名」改为 textarea「一句话、一段经历、一个主题都行」，`name="opening"`。
- 三个低门槛快捷入口（按钮点击预填 textarea）：
  - 我有一个想法，想把它讲清楚。
  - 我有一段经历，想整理成文章。
  - 我有一个主题，还不知道怎么展开。
- **书名不再是必填**：`createProjectAction` 用 opening 的前 24 字作工作名（去掉「我想写/关于」等前缀，截断加省略号），空 opening 时回落「未命名稿子」。完整立项仍在 `/setup` 随时补。
- **首句进对话**：创建事务后调用 `appendMessage`（`role='user'`, `source='user'`, `content=opening`, `trace=[]`）把首句落成工作台第一条消息。这样用户进工作台就看到自己刚说的话 + 主编追问，而不是空白页。
- 边界：opening 以 2000 字为上限（Zod），不调 LLM、不摘要改写、原样入库（遵守纪律「原话不摘要不改写」）；写入失败不影响项目创建成功（降级为不写首句，工作台仍可用）。

### 3.2 五阶段条（替代 StageTabs 10 项）

新建组件 `StageNav`（服务端组件，`components/features/StageNav.tsx`），置于项目布局 `app/studio/[id]/layout.tsx` 原 `StageTabs` 位置。五阶段到现有页面的映射（**只改入口，不删路由**）：

| 阶段 | 目标路由 | 说明 |
|---|---|---|
| 构思 | `/workbench` | 对话采集思想；原「访谈」页合并为可选独立交互，从构思阶段「更多」进入 |
| 结构 | `/outline` | 章纲；确认后生成章节 |
| 写作 | `/chapter/[firstChapterId]` 或 `/outline` | 有章节进第一章，无章节提示先建结构；章节编辑页属此阶段 |
| 审校 | `/audit` | 审校证据表；原「规则」页并入此阶段入口 |
| 交付 | `/export` | 导出 |

- 当前阶段高亮，已完成可返回，后续可进入但缺信息时提示（不阻断）。
- 阶段完成判据用真实数据：构思=有消息/观点卡；结构=有章节；写作=章节有正文；审校=有审校记录；交付=导出过。
- **更多工具**（下拉或抽屉）：立项 `/setup`、访谈 `/interview`、知识库 `/knowledge`、规则 `/rules`、DNA `/dna`、增长 `/growth`、消融 `/ablation`。UX-6 前用可展开的一行二级入口，不做复杂抽屉。
- 兼容：`StageTabs` 文件保留不删（避免其他页面引用断链），但项目布局不再渲染它。

### 3.3 落点统一

- `app/studio/page.tsx:80` 列表项 `href` 从 `/studio/${id}` 改为 `/studio/${id}/workbench`。
- `/studio/${id}` 概览页保留（可从工作台 rail 进入），不再作为默认落点。

### 3.4 工作台状态行（文字化）

在 `app/studio/[id]/workbench/page.tsx` 的 section head 里加一条状态行（服务端可知的部分）：
- 当前阶段：`构思`（按章节/消息状态推导）
- 当前任务：一句人话「先把想法说出来，主编会追问」或「已有 N 章，可以继续写作」
- 地基提示沿用现有 `gaps`（`projectGaps`），文案从「地基还缺 N 项」保留（不新增术语）。
- AI 状态与停止反馈已在 `ChatWorkspace` 有文字（`角色协作中…` / `已停止…`），本阶段不重复造，只把颜色/图标辅助化。
- 保存状态：章节编辑器属 UX-4；工作台本轮只保证「消息已落库」的事实表述（SSE 逐条落库已有），不虚构「自动保存中」动画。

### 3.5 驾驶等级前台表达（规范 §8）

- `DriveControl` 保留 L0–L4 底层映射，前台增加用户可懂的名称与权限说明（复用 `DRIVE_LEVEL_LABELS` 已有文案，它本就是人话）。
- 显示改为「协作模式：辅助 / 协作写作 / 高度自动…」+ 一句话「AI 能做什么/不会做什么」，L0–L4 作为小字标注保留（高级用户可见），不作为主标签。
- 不改 `setDriveLevelAction` 契约、不改后端等级语义。

---

## 4. 明确不做（本阶段边界）

- 不改任何数据表结构、API 契约、Agent 编排、三条不变纪律。
- 不删任何路由（访谈/立项/知识库/规则/DNA/增长/概览全部保留）。
- 不做沉浸式编辑器（UX-4）、不做审校意见化（UX-5）、不做移动端三主视图（UX-6）。
- 「更多工具」本阶段用轻量二级入口，不引入新的抽屉组件体系（避免功能堆叠）。
- 不部署公网（REQ-003）。

---

## 5. 风险与对策

| 风险 | 对策 |
|---|---|
| opening 写入首句改变对话起点 | 只写 user 消息、trace 空、原样入库；失败降级不影响建项目；专项回归断言首句落库 |
| 工作名自动截取可能截断语义 | 保留完整 opening 在对话里，工作名只是可改的显示名 |
| 五阶段条改动项目布局影响所有项目页 | 只替换导航组件，页面内容与路由不动；回归覆盖每阶段页可达 |
| 「更多工具」隐藏原平级入口导致找不到 | 一级阶段条 + 二级入口仍可见（不折叠到图标菜单），UX-6 再做真正的抽屉 |
| 驾驶等级改名与后端语义漂移 | 只改显示文案，值仍是 L0–L4，契约不动 |

---

## 6. 落地清单与验收

### 6.1 改动文件（最小面）

| 文件 | 改动 |
|---|---|
| `app/studio/new/page.tsx` | 自然语言开场：server 页「你现在最想写什么？」提问 + `ActionNotice` |
| `components/features/OpeningForm.tsx` | 新增：client 表单，三个快捷入口 + textarea `opening`（原话原样提交） |
| `app/studio/actions.ts` | `createProjectAction` 读 `opening` 派生工作名、建项目后 `appendMessage` 写首句（失败降级）；落工作台 |
| `lib/opening.ts` | 新增纯函数 `titleFromOpening`（去前缀/截断/回落），供 action 与回归共用 |
| `lib/validations/writing.ts` | `projectDraftSchema` 加可选 `opening` 字段（≤2000 字） |
| `app/studio/page.tsx` | 列表项落点改 `/workbench` |
| `components/features/StageNav.tsx` | 新增：五阶段条 + 更多工具二级入口 |
| `app/studio/[id]/layout.tsx` | `StageTabs` 换 `StageNav` |
| `components/features/DriveControl.tsx` | 前台协作模式名称 + 权限说明，L0–L4 降为小字标注 |
| `app/studio/[id]/workbench/page.tsx` | 状态行文字化（当前阶段/当前任务） |
| `scripts/check-ux2.mjs` | 专项回归：首句落库、落点统一、五阶段可达、驾驶契约不变 |
| `package.json` | 注册 `check:ux2` |
| `docs/12` / `docs/README.md` / `LEDGER.md` | 方案与台账同步 |

### 6.2 验收结果（2026-12-12 实测）

| 项 | 结果 | 证据 |
|---|---|---|
| `npm run typecheck` | PASS | tsc --noEmit 无错 |
| `npm run check` | PASS | 43 通过 / 0 失败 / 1 既有警告 |
| `npm run build` | PASS | 生产构建成功，`/studio/new` 1.22 kB |
| `npm run check:ux2` | PASS | 4 组全绿：工作名派生 / 首句原样落库+trace空+owner隔离 / 落点一致+五阶段+驾驶契约 / 旧路由全保留 |
| `npm run check:pipeline` | PASS | P1 闭环 11 项全绿，UX-2 改动无回归 |
| 新建页端到端渲染 | PASS | 带匿名签名会话 `/studio/new` HTTP 200，实测渲染「你现在最想写什么」+ 三快捷入口 + `name="opening"` |
| 三条不变纪律 | PASS | 首句 role/source=user、trace 空、原样入库；驾驶值仍 L0–L4，契约未动 |
| 真实浏览器截图 | **待做** | 本机屏幕录制/辅助功能权限未授予，如实标注不冒充通过 |

### 6.3 交 UX-3+ 的未解决项

- 思想区右栏就地交互的视觉重排（UX-3）。
- 编辑器沉浸感与 AI 差异（UX-4）。
- 审校意见化、辅助工具统一页面（UX-5）。
- 移动端三主视图、抽屉、可访问性（UX-6）。
- 真实浏览器截图（受本机权限限制，交有权限环境）。

---

## 7. 一句话

UX-2 让新用户「一句话开局」：进场先说想写什么，首句直接进工作台；导航从 10 项平级收敛成五阶段，新建与重进落点统一，状态全部用人话表达。
