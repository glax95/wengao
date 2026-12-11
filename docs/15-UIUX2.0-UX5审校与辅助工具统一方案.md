# 问稿 UI/UX 2.0 · UX-5 审校、消融和辅助工具统一方案

> 文档定位：UX-5「先设计、后实现」的设计交付物。依据 UI/UX 2.0 规范 §4.6/§11.7、UX-1（`docs/11`）、UX-4（`docs/14`）成果。
> 交付边界：**本阶段只做本地版，不部署公网**（REQ-003）。业务层（表 / API / 六 Agent / 三条纪律）全程不动。
> 状态：**方案定稿且已实现**（2026-12-12）。验收见 §6；真实浏览器截图受本机屏幕录制权限限制未做，如实标注不冒充通过。

---

## 1. 本阶段目标（规范 UX-5 验收）

> 用户知道每条审校建议的依据；知道 A/B 实验改变了什么；不会把 AI 评价误认为作者评价或真实读者数据。

拆成五件事：
1. **审校编辑意见**：失败项按「问题位置 / 发现的问题 / 为什么重要 / 依据 / 修改建议 / 作者操作」六段呈现，不再是一行行勾选题。
2. **原文定位**：把证据里的「第 N 章「标题」」映射到具体章节，一键跳到该章编辑。
3. **采纳 / 忽略流程**：每条失败项可标记「去改 / 稍后处理 / 忽略本次」，纯本机阅读辅助，**不写库、不改判定**，界面明示这一点。
4. **A/B 状态与来源**：实验状态（计划中 / 进行中 / 已完成 / 已取消）用中文解释；四维评价逐条标来源，并常驻「模型意见 ≠ 作者评价 ≠ 真实读者数据」来源说明。
5. **辅助工具统一页头**：知识库 / 规则 / DNA / 增长 / 消融共用一套页头组件，含返回工作台入口，消除四套页头并存。

---

## 2. 现状事实（逐行核实）

| 能力 | 现状 | 位置 |
|---|---|---|
| 审校列表 | 每条=规则名 + 证据 + 判定依据 + 来源 + 「先问自己」，扁平陈列；证据文本含「第 N 章「标题」」 | `app/studio/[id]/audit/page.tsx:92-132` |
| 章节映射 | 审校页已取 `chapters`（含 `idx`/`id`/`title`），可定位但未用 | `audit/page.tsx:24-27`；`getBookForExport` `lib/repo/writing.ts:327` |
| 规则字段 | `check`（怎么验）、`plain`（一句话）、`ask[]`（教练会问）、`origin`（来源）齐全 | `lib/standard/rules.ts:13-24` |
| 实验状态 | 数据库 `planned/running/done/cancelled` 有枚举，页面只显示「未生成对照版 / 多变量 / 偏好」 | `lib/repo/ablation.ts:26`；`AblationList.tsx:109` |
| 对照与评价 | A/B diff + 「只看修改」已实现；四维评价已标 `SOURCE_LABELS` 与 `model-opinion` | `AblationCompare.tsx`、`AblationEvaluations.tsx` |
| 来源口径 | `source` 四值 `ai/author/platform/system`，`platform` 仅作者补录才出现 | `ablation-view.ts:64-69` |
| 工具页头 | 知识库 / DNA / 增长 / 消融用 `inst-section-head`；规则 / 审校用自定义 `p.eyebrow + h1`，四套并存 | `knowledge/page.tsx:31`、`dna/page.tsx:16`、`growth/page.tsx:33`、`ablation/page.tsx:27`、`rules/page.tsx:152` |

结论：五项改造全是呈现层 + 纯函数，无需新表、无需新 action、无需调 LLM。审校判定仍由 `auditBook` 即时计算，工具只做解释与导航。

---

## 3. 设计决策（UX-5）

### 3.1 六段编辑意见 + 原文定位（纯函数）

新增 `lib/audit-view.ts`（纯函数，不连库、不调模型）：
- `locateAuditEvidence(evidence, chapters)`：从证据里正则抽「第 N 章」，用 `idx` 匹配章节返回 `{ chapterId, label }`；无匹配返回 `null`，界面如实写「未定位到具体章节」，不编造位置。
- `toEditorialIssue(item, rule)`：把 `StandardAuditItem + EditorialRule` 映射成六段视图：
  - 位置 ← `locateAuditEvidence`
  - 发现的问题 ← `item.evidence`
  - 为什么重要 ← `rule.rule`（规则的「要求」）
  - 依据 ← `rule.check` + `rule.origin`，并标「机械检测 / 作者人工证据 / 编辑建议」
  - 修改建议 ← `rule.ask[]`（教练会问），无则写「规则未给教练问题，自己按依据改」
  - 作者操作 ← 客户端三态
- `isCoreRule(id)`：复用 `DEFAULT_RULE_IDS` 判定依据类型，核心规则标「出版硬标准 · 机械检测」，其余按来源前缀解释。

### 3.2 采纳 / 忽略流程（本机状态，不落库）

新增 client 组件 `AuditIssueList.tsx`：
- 每条失败项有三态 `todo / later / ignored`（默认 `todo`），按钮「去这章修改」（跳定位到的章节）/「稍后处理」/「忽略本次」/「恢复」。
- 顶部常驻一行说明：「标记只在这次页面里帮你排序，不写进稿件、也不改变规则判定；判定以保存的审校记录为准。」
- 通过项折叠进 `<details>` 摘要，不占据视觉；总数仍显示「N / M 通过」，**不给总分**。

> 取舍：不做服务端持久化。理由——① 业务层不动；② 三条纪律「无依据不落库」；③ 处理状态是阅读辅助，不是判定证据。若将来要跨设备保留，另立 REQ 再说。

### 3.3 A/B 状态说明与评价来源提示

- `lib/ablation-view.ts` 增 `EXPERIMENT_STATUS_LABELS`（planned/running/done/cancelled → 中文 + 一句解释）、`evaluationSourceHint(source)`（每个来源一句「是谁给的、能不能当真读者数据」）。纯展示常量，不动实验引擎。
- `AblationList.tsx`：历史行显示中文状态与含义，多变量仍明确「不可归因」。
- `AblationEvaluations.tsx`：顶部常驻来源图例——模型意见只是参考、作者偏好是你自己选的、已补录平台数据是你填的、系统测量是本地算的；**都不是自动采集的真实读者数据**。
- 实验详情页：「本次改了什么」用 `ruleBefore → ruleAfter` 的中文解释常驻，状态用中文标签。

### 3.4 辅助工具统一页头

新增 server 组件 `ToolPageHeader.tsx`：`eyebrow / title / description / badge? / backHref`，统一 `--ui-*` 令牌与「返回工作台」入口。接入知识库 / 规则 / DNA / 增长 / 消融五页，保留各自正文组件与 action 不变。

### 3.5 不改的东西

- `auditBook` / `applySignatures` / 规则开关 / 实验引擎 / 所有 API 与 Server Action 契约。
- 四条评价维度独立、不给总分；`model-opinion` 标记与配额纪律。
- 规则来源四类受控前缀、作者签字门槛。

---

## 4. 关键取舍与边界

- **定位失败如实说**：证据里没有「第 N 章」时显示「未定位到具体章节」，不模糊匹配到别的章。
- **三态是本机阅读辅助**：刷新后回到 `todo`，界面明示；不假装保存，不写 localStorage 冒充持久化。
- **来源口径不混**：`platform` 数据只有作者补录才存在；界面明确「本工具不会自动抓取平台数据」。
- **零规则 / 空章节**：审校页保持既有提示，编辑意见列表为空时不报错。

---

## 5. 验证标准

- 执行器局部快测：`npm run check:ux5`（真调 `locateAuditEvidence` / `toEditorialIssue` / `evaluationSourceHint`，检查边界：无章号、未知规则、四来源）+ `npm run check:ablation`（既有实验回归不退化）。
- 合并前全量门禁：`npm run typecheck`、`npm run check`、`npm run build`、`npm run check:p7`、`npm run check:ux4`。

---

## 6. 实现与验收记录

- 新增：`lib/audit-view.ts`、`components/features/AuditIssueList.tsx`、`components/features/ToolPageHeader.tsx`、`scripts/check-ux5.mjs`。
- 改动：`app/studio/[id]/audit/page.tsx`、`components/features/ablation-view.ts`、`components/features/AblationList.tsx`、`components/features/AblationEvaluations.tsx`、`app/studio/[id]/ablation/[experimentId]/page.tsx`、五页工具页头接入、`app/globals.css`、`package.json`。
- 验收（2026-12-12）：`check:ux5` / `check:ablation` / `typecheck` / `check` / `build` / `check:p7` / `check:ux4` 全通过；详见当日工作日志。
- 真实浏览器截图：本机屏幕录制权限未授予，未做，不冒充通过。
