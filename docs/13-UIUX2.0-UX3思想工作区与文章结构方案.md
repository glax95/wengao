# 问稿 UI/UX 2.0 · UX-3 思想工作区与文章结构方案

> 文档定位：UX-3「先设计、后实现」的设计交付物。依据 UI/UX 2.0 规范 §4.3/§4.4/§7.4、UX-0 定稿（`docs/10`）、UX-2（`docs/12`）成果。
> 交付边界：**本阶段只做本地版，不部署公网**（REQ-003）。
> 状态：**方案定稿且 §6.1 已实现**（2026-12-12）。验收见 §6.2；真实浏览器截图受本机屏幕录制权限限制未做，如实标注不冒充通过。

---

## 1. 本阶段目标（规范 UX-3 验收）

> 作者原话、确认观点、AI 推断、外部事实和待核实内容不会混淆；大纲可以编辑和持久化。

这三条能力 P7/P5 已在数据层与后端实现。UX-3 是**呈现层重排**，不是重做业务：
1. 思想工作区从「观点平铺列表」改为按六类思想对象分组，每组带来源与状态标签（规范 §4.3「目前理解了什么」）。
2. 补「待解决」区：未回答的 AI 追问 + 待验证事实卡（objectType=fact / pending），让作者知道还缺什么。
3. 文章结构区：显示当前章节列表与「去结构页」入口，与五阶段条呼应。
4. 大纲页已是「AI 提议→作者改→确认建章」且可编辑持久化，本阶段只做文案对齐（阶段标签从「阶段 04·章纲」改「结构」），不碰业务。

---

## 2. 现状事实（逐行核实）

| 能力 | 现状 | 位置 |
|---|---|---|
| 五来源标签 | 作者原话/作者已确认/个人知识库/外部资料/AI 生成 | `lib/agent/types.ts` `SOURCE_LABELS` |
| 六类对象 | claim/experience/evidence/counter/fact/preference，旧卡 null 不猜类别 | `components/features/WorkPanel.tsx:67-74` |
| 三态 | pending/confirmed/excluded + 符号 □/☑/☒ | `WorkPanel.tsx:76-80,133-155` |
| 就地确认/排除/标类别 | Server Action 三按钮，returnTo 回本页 | `WorkPanel.tsx:161-194` |
| 草稿/审查 tab | 按 agentRole + trace 过滤，来源纪律正确 | `WorkPanel.tsx:94-98` |
| 未决问题 | `extractOpenQuestions` 纯函数从消息提取，**不落库**（展示预算 5 条） | `lib/agent/writing-context.ts:145-155` |
| 确认关追问 | `extractSignals` 返回 answeredAgentIds，历史确认只关指向的那条 | `lib/agent/writing-context.ts:144` |
| 大纲可编辑持久化 | AI 提议可改标题/论点/缺口/章号，确认事务建章；作者改过以作者为准 | `app/studio/[id]/outline/page.tsx` + `writing.ts` |
| 思想区是平铺 | 右栏一个 tab 内 ideas 直接 map，无分组、无待解决区 | `WorkPanel.tsx:127-200` |

关键结论：**后端数据全齐，缺的只是呈现分组和待解决区**。不改任何表、API、仓储、Agent 编排。

---

## 3. 设计决策（UX-3）

### 3.1 思想工作区分组视图（不换组件骨架）

`WorkPanel` 的「观点」tab 重排为四个区块，均用现有 `ViewIdea[]` 与 `ViewMessage[]`：

1. **待解决**（置顶）：两条来源——
   - 未回答的 AI 追问：服务端用 `extractSignals(rawMessages)` 得 `answeredAgentIds`，再 `extractOpenQuestions(rawMessages, answered)` 提出，以只读列表展示，文案「主编还想问你」。
   - 待验证事实：`objectType==='fact'` 或 `status==='pending'` 的卡中筛出，文案「还没核实的说法」。
   - 空时给明确空状态，不写「暂无数据」。
2. **六类分组**：核心观点/个人经历/支持论据/反面观点/待验证事实/作者偏好。每组一个可折叠 `<details>`，默认展开有内容的组；未分类卡（objectType=null）单列「未分类」组，不按 tag 猜。
3. **文章结构**：章节数 + 「去结构页调整 →」链接（`StageNav` 的结构阶段路由）。
4. 草稿/审查两个 tab 保留不动（来源纪律已正确）。

每组卡片仍保留 P7 的就地确认/排除/标类别、`IdeaProvenance`（出处/支撑/反证/确认关联），一行一卡，不堆徽章。

### 3.2 未决问题的服务端计算（复用纯函数，不新增存储）

在 `workbench/page.tsx` 用已取到的 `rawMessages`（MessageRow[]）调用 `extractSignals` + `extractOpenQuestions`，把 `openQuestions: string[]` 传给 `WorkbenchShell` → `WorkPanel`。
- 这是**展示**，不是落库；5 条上限是展示预算，不涉及 P7「确认落卡无上限」纪律。
- 只用已有消息，不调 LLM、不查新表；失败不影响工作台（空数组降级）。
- 被作者排除的确认目标不复活：沿用 `extractSignals` 的 excludedTargets 逻辑（P7 已锁）。

### 3.3 来源不混淆（既有能力，显式确认）

- 五来源标签、六类对象、三态符号全部保留，不合并成一个「材料」列表。
- AI 推断来源=`ai` + 状态=`pending` 明确区分于作者确认=`confirmed`。
- 反证标红但始终带文字「反证：」，不靠颜色单独传达（规范 §10）。

### 3.4 大纲页文案对齐（最小改动）

- `outline/page.tsx` 顶部「阶段 04·章纲」→「结构阶段」，`metadata.title` 从「章纲」→「结构」，与五阶段条一致。
- 不改提议表单、确认逻辑、章节编辑表单的任何字段与 action。

---

## 4. 明确不做（本阶段边界）

- 不改数据表、仓储、API、Agent 编排、Server Action 契约。
- 不删路由；不改草稿/审查 tab 的过滤逻辑。
- 不做沉浸式编辑器（UX-4）、审校意见化（UX-5）、移动端三主视图（UX-6）。
- 不引入新状态管理库；`WorkbenchShell` 的 useState 镜像机制保持。
- 不部署公网（REQ-003）。

---

## 5. 风险与对策

| 风险 | 对策 |
|---|---|
| 分组后卡片顺序变化影响 P7 就地确认 | 表单 action 不变、key 仍用 idea.id，分组只改容器；check:ux3 断言三按钮仍在 |
| 未决问题服务端计算增加开销 | 复用已取到的 rawMessages 纯函数计算，无额外查询；空数组降级 |
| 待验证事实与「待解决追问」重复 | 追问来自消息、事实卡来自 idea_cards，两类不同来源，分两小节展示 |
| 阶段标签改名影响书签/测试 | 路由不变，只改显示文案与 metadata；回归断言路由可达 |

---

## 6. 落地清单与验收

### 6.1 改动文件（最小面）

| 文件 | 改动 |
|---|---|
| `components/features/WorkPanel.tsx` | 「观点」tab 重排为待解决区 + 六类分组 + 文章结构区；草稿/审查 tab 不动 |
| `app/studio/[id]/workbench/page.tsx` | 用 extractSignals/extractOpenQuestions 算 openQuestions 传给 Shell |
| `components/features/WorkbenchShell.tsx` | 透传 openQuestions |
| `app/studio/[id]/outline/page.tsx` | 阶段文案「结构」对齐（不改业务） |
| `scripts/check-ux3.mjs` | 专项回归：分组渲染、未决问题来源正确、就地确认仍在、来源/状态标签不混淆、大纲可编辑持久化 |
| `package.json` | 注册 `check:ux3` |
| `docs/13` / `docs/README.md` / `LEDGER.md` | 方案与台账同步 |

### 6.2 验收结果（2026-12-12 实测）

| 项 | 结果 | 证据 |
|---|---|---|
| typecheck / check / build | PASS | check 43 通过 / 0 失败 / 1 既有警告；构建成功 |
| `npm run check:ux3` | PASS | 5 组全绿：未决提取 / 确认只关对应条 / 排除不复活 / 六类分组+就地确认+来源状态 / 大纲持久化+文案 |
| `npm run check:p7` | PASS | 7 组全绿，思想资产与大纲闭环未被 UX-3 破坏 |
| 端到端渲染 | PASS | 带签名会话访问临时项目工作台 HTTP 200，服务端预渲染含「待解决」「主编还想问你」「文章结构」「核心观点」分组、思想卡原文与追问全文；测后临时数据精确清理 |
| 六类分组 / 未分类兜底 | PASS | GROUP_ORDER 六类 + uncategorized，旧卡 objectType=null 不按 tag 猜 |
| 五来源三态不混淆 | PASS | SOURCE_LABELS/STATUS_LABELS 保留，check:ux3 静态断言 |
| P7 就地确认三按钮 | PASS | confirm/exclude/setType 三个 action 未改，静态断言锁死 |
| 大纲可编辑持久化 | PASS | confirmOutlineAction/saveOutlineAction 未改；check:p7 全绿 |
| 真实浏览器截图 | **待做** | 本机屏幕录制/辅助功能权限未授予，如实标注不冒充通过 |

### 6.3 交 UX-4+ 的未解决项

- 编辑器沉浸感与 AI 差异（UX-4）、审校意见化（UX-5）、移动端（UX-6）。
- 真实浏览器截图（受本机权限限制，交有权限环境）。

---

## 7. 一句话

UX-3 让作者一眼看清「AI 理解了什么、还缺什么」：思想区按六类分组、来源状态不混、待解决问题置顶；大纲保持可编辑持久化，只把阶段文案对齐五阶段。
