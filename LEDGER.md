# 开发台账 LEDGER

> 多 Agent 协作的单一事实来源。任何 Agent 动手前先读，交付后必写。
> 整个项目只保留这一份台账；变更记录只追加、不删除、不覆盖。
> 七章：模块所有权 / 任务看板 / 变更记录 / 接口契约 / 请求与阻塞 / 交接 / 技术债。

- 项目名称：问稿（wengao）
- 最后更新：`2026-12-10 16:27` by `content-director-agent`
- 自检命令：macOS/Linux `python3 scripts/check_standards.py . --multi-agent`；Windows `python scripts\check_standards.py . --multi-agent`（或 `py -3`）
- 当前自检：43 通过 / 0 失败 / 1 警告（WARN 见第 7 章 DEBT-001）

## 1. 模块所有权（Owner 表）

| 模块 / 目录 | 文件范围 | Owner Agent | 状态 | 备注 |
|---|---|---|---|---|
| 出版标准引擎 | `lib/standard/**` | content-director-agent | 已完成 | 8 条标准、机械门禁、模型分类、独立审校；与知一 ONEHOUR 同源，改文本必须先改这里 |
| 教练引擎 | `lib/coach/**` | content-director-agent | 已完成 | 题库 + 朱批生成；P0 起 CoachBrief 增可选 drafts 字段，但仍按来源纪律过滤，无 trace 不落库 |
| 数据层 | `lib/db/**`、`db/schema.sql`、`lib/repo/**` | backend-agent | 已完成 | 所有查询带 ownerId，归属校验只在仓储层一处；`rules.ts` 的规则读写也遵循同一条 |
| 动态规则库 | `lib/standard/default-rules.ts`、`lib/standard/rules.ts`、`lib/repo/rules.ts`、`app/studio/[id]/rules/**`、`scripts/check-dynamic-rules.mjs` | content-director-agent | 已完成 | 预置规则只做种子；每本书独立启停；自定义规则只认作者写下的证据 |
| 会话与鉴权 | `lib/auth/**`、`middleware.ts` | backend-agent | 已完成 | 匿名编号 + HMAC 签名 cookie，v1 不做账号体系 |
| 写作工作台页面 | `app/studio/**`、`components/features/**` | frontend-agent | 已完成 | 概览/立项/访谈/章纲/写作/审校/导出 |
| 站点外壳 | `app/layout.tsx`、`app/page.tsx`、`app/standards`、`app/about`、`components/layout/**` | frontend-agent | 已完成 | 首页与标准页共用同一份规则文本 |
| 导出接口 | `app/api/export/[id]/route.ts` | backend-agent | 已完成 | 只拼装作者已写的字，不生成内容 |
| 安全头与 CSP | `next.config.ts` | backend-agent | 已完成 | 内联脚本必须放行，否则页面不水合（见 DEBT-003 的说明） |
| AI 工作台地基（P0） | `lib/agent/**`、`lib/llm/**`、`lib/crypto/**`、`lib/repo/conversation.ts`、`app/studio/[id]/workbench/**`、`components/features/DriveControl.tsx`、`scripts/check-workbench.mjs`、`scripts/check-llm.mjs` | content-director-agent | P0 已完成 | 六角色契约、LLM 统一接口、凭证 AES-256-GCM 加密、新表仓储、驾驶控件；不含 LLM 实际编排（P1） |
| P1 智能写作闭环 | `lib/agent/intents.ts`、`lib/agent/handlers.ts`、`lib/agent/orchestrator.ts`、`app/api/chat/**`、`components/features/ChatWorkspace.tsx`、`ChatComposer.tsx`、`ChatMessageCard.tsx`、`WorkPanel.tsx`、`WorkbenchShell.tsx`、`workbench-view.ts`、`app/studio/[id]/workbench/page.tsx`、`scripts/check-pipeline.mjs`、`scripts/check-pipeline-live.mjs` | content-director-agent | P1 已完成 | 意图路由 + 六角色后台协作 + 素材捕捉 + 草稿 trace 闸门 + 逐章审查 + 三栏界面 + SSE；取消写 status=cancelled；降级不伪造；知识库检索 P2 再接 |
| P2 个人知识接入 | `lib/agent/research.ts`、`app/api/knowledge/route.ts`、`app/studio/[id]/knowledge/page.tsx`、`components/features/KnowledgeForm.tsx`、`KnowledgePanel.tsx`、`StageTabs.tsx`、`scripts/check-research.mjs`、`scripts/check-research-live.mjs` | content-director-agent | P2 已完成 | 确定性检索（分词/切段/反证提取）+ 粘贴/文件/最小 API 登记 + 凭证服务端加密 + 撤销即删 + 四类来源标签落地；命中经编排层带出处/论点/反证落卡 |
| P3 风格与增长 | `lib/repo/growth.ts`（新，从 conversation.ts 拆出）、`lib/agent/dna.ts`、`lib/agent/retrospective.ts`（新增）、`app/api/dna/**`、`app/api/works/**`、`app/studio/[id]/dna/**`、`app/studio/[id]/growth/**`、`components/features/DnaPanel.tsx`、`GrowthPanel.tsx`、`WorkDetailPanel.tsx`、`growth-view.ts`（新增）、`StageTabs.tsx`、`WorkbenchShell.tsx`、`scripts/check-growth.mjs`、`check-growth-live.mjs` | content-director-agent | P3 已完成 | 写作 DNA 五维确定性统计（只算作者数据、不给总分）+ 作品档案客观摘要 + 指标只认 manual/file + AI 复盘（真实指标+数字白名单硬闸门+降级不冒充）+ 单变量实验 + 复盘结论反向沉淀为 ai 素材卡；仓储独立成 growth.ts |

## 2. 当前任务看板

状态只允许四个值：`待办` / `进行中` / `已完成` / `阻塞`。

| 任务 ID | 任务描述 | Owner | 状态 | 依赖任务 | 更新时间 |
|---|---|---|---|---|---|
| TASK-001 | 项目初始化与 git | content-director-agent | 已完成 | — | 2026-12-06 18:10 |
| TASK-002 | 数据层：Neon Postgres + Drizzle schema + 迁移脚本 | backend-agent | 已完成 | TASK-001 | 2026-12-06 18:40 |
| TASK-003 | 出版标准引擎：8 条 + 机械门禁 + 模型分类 + 独立审校 | content-director-agent | 已完成 | TASK-001 | 2026-12-06 19:05 |
| TASK-004 | 教练引擎：题库、朱批、追问、素材完整度 | content-director-agent | 已完成 | TASK-003 | 2026-12-06 19:15 |
| TASK-005 | 页面与交互：概览/立项/访谈/章纲/写作/审校/导出 | frontend-agent | 已完成 | TASK-002 TASK-004 | 2026-12-06 20:20 |
| TASK-006 | 验证：typecheck / build / 自检 / 真实浏览器走通全链路 | content-director-agent | 已完成 | TASK-005 | 2026-12-06 21:05 |
| TASK-007 | 修复新访客点「开始我的第一本」被弹回首页 | backend-agent | 已完成 | TASK-006 | 2026-12-07 11:10 |
| TASK-008 | 出版标准页改版：用户选定「审校仪器」方向，落成完整页 | frontend-agent | 已完成 | TASK-006 | 2026-12-07 13:10 |
| TASK-009 | 审校仪器 UI 设计规范文档与全站视觉统一 | frontend-agent | 已完成 | TASK-008 | 2026-12-08 07:41 |
| TASK-010 | 固定八条改为数据库驱动的作者规则库（启停/自定义/人工判定） | content-director-agent | 已完成 | TASK-003 TASK-009 | 2026-12-09 16:20 |
| TASK-011 | 从《写作是门手艺》提炼 57 条书中规则包并接入规则库 | content-director-agent | 已完成 | TASK-010 | 2026-12-10 07:10 |
| TASK-012 | 归档两份产品方向文档，oil-explore 摸底 + oil-plan 出 L3 改造规格 | content-director-agent | 已完成 | TASK-011 | 2026-12-10 12:20 |
| TASK-013 | 按 L3 规格 P0–P4 分阶段重构为 AI 原生思想写作工作台 | content-director-agent | 已完成 | TASK-012 | 2026-12-10 15:30 |
| TASK-014 | P1 智能写作闭环：主对话空间、六 Agent 编排、素材流、动态工作区三栏 | content-director-agent | 已完成 | TASK-013 | 2026-12-10 14:15 |
| TASK-015 | P2 个人知识接入：知识库连接、研究员检索带来源与反证、四类来源标签落地 | content-director-agent | 已完成 | TASK-014 | 2026-12-10 14:40 |
| TASK-016 | P3 风格与增长：写作 DNA 五维画像、作品档案、手动数据补录/文件导入、AI 复盘、增长实验（单变量）、反向沉淀 | content-director-agent | 已完成 | TASK-015 | 2026-12-10 15:30 |
| TASK-017 | P4 打磨与合规：七条强制规范本期做（黑白双色双主题/字号调节/禁双指缩放/图标统一已满足/神经语音本期）、README/DESIGN 全文去「不代写」、DEBT-005~010 清偿、真机截图验收 | content-director-agent | 已完成 | TASK-016 | 2026-12-10 17:20 |
| TASK-018 | P5 消融实验：归档 `docs/03` 需求真源，oil-explore 两路摸底 + oil-plan 出 P5 规格（`docs/04`），独立挑刺修订闭环，待 Q12–Q14 拍板 | content-director-agent | 已完成（方案就绪，实现待拍板） | TASK-017 | 2026-12-10 16:27 |
| TASK-019 | P5 消融实验实现：规则来源四类、单规则消融对照、双栏差异、四维评价、原稿保护与回滚、历史与偏好 | content-director-agent | 已完成（深审两轮 + 定向复审 PASS） | TASK-018 | 2026-12-10 18:05 |
| TASK-020 | 开题流程简化：`/studio/new` 只收工作名，创建后直接进工作台，完整立项表单留在 `/setup` | content-director-agent | 已完成（真实会话主路径 + 回归通过） | TASK-019 | 2026-12-10 21:09 |
| TASK-021 | P6 实施方案：L3 规格 `docs/05-P6实施方案.md`，独立挑刺 9 条修订闭环 | content-director-agent | 已完成 | TASK-020 | 2026-12-10 22:00 |
| TASK-022 | P6-1 修复现有确定性问题：章节错链、旧文案、复盘退款、env 说明、404、Action 反馈、DNA 错误色、移动端导航 | content-director-agent | 已完成（check:p6-1 加强版全绿 + 深审两轮 PASS） | TASK-021 | 2026-12-10 22:26 |
| TASK-023 | P6-2 打通真实 AI 写作流程与上下文连续性（WritingContext + AgentHandoff + llm_calls 审计） | content-director-agent | 已完成（check:p6-2 全绿 + 深审两轮 PASS，真实模型待配置） | TASK-022 | 2026-12-10 22:53 |
| TASK-024 | P6-3 提高消融实验可信度（provenance + 结论状态 + 控制变量） | content-director-agent | 已完成（check:p6-3 全绿 + 深审两轮 PASS，真实模型待配置） | TASK-023 | 2026-12-10 23:36 |
| TASK-025 | P6-4 工程质量与安全补强（同源/CSP nonce/请求体上限/CI/备份恢复） | content-director-agent | 已完成（check:p6-4 全绿 + 深审修复后复审，备份恢复演练通过） | TASK-024 | 2026-12-10 23:53 |
| TASK-026 | P6-5 产品体验验收 + 生成 `docs/P6-ITERATION-REPORT.md` | content-director-agent | 已完成（验收全绿，报告已落盘并交付审查） | TASK-025 | 2026-12-11 00:18 |

## 3. 变更记录（Append-only）

> 只追加新行。写错用新行更正并注明「更正第 N 行」，不删除历史行。

| 时间 | Agent | 改动文件 | 变更摘要 | 关联任务 ID |
|---|---|---|---|---|
| 2026-12-06 18:08 | scaffold | 全项目 | 脚手架初始化（目录/配置/CI/自检脚本） | TASK-000 |
| 2026-12-06 18:40 | backend-agent | `lib/db/schema.ts`、`db/schema.sql`、`lib/db/client.ts`、`scripts/migrate.mjs`、`scripts/dev-db.mjs`、`lib/auth/*`、`middleware.ts` | 四张表（users/projects/chapters/interviews/audits 中的 audits 独立）、归属校验仓储层、匿名签名会话、本地 Postgres 开发实例 | TASK-002 |
| 2026-12-06 19:05 | content-director-agent | `lib/standard/rules.ts`、`gates.ts`、`taxonomy.ts`、`audit.ts` | 8 条出版标准（id 固定）、10 项机械门禁、六族十五类模型分类、独立审校（未过项照写） | TASK-003 |
| 2026-12-06 19:15 | content-director-agent | `lib/coach/questions.ts`、`lib/coach/engine.ts` | 八类素材题库与追问；朱批由稿子状态推导，类型里不含正文，从结构上排除代写 | TASK-004 |
| 2026-12-06 20:20 | frontend-agent | `app/studio/**`、`components/features/**`、`app/page.tsx`、`app/standards/page.tsx`、`app/api/export/[id]/route.ts` | 七个阶段页面、编辑器实时门禁、朱批面板、Markdown 导出 | TASK-005 |
| 2026-12-06 20:52 | backend-agent | `next.config.ts` | 修正 CSP：内联脚本放行（`script-src 'self' 'unsafe-inline'`，开发另加 `'unsafe-eval'`）。此前 `script-src 'self'` 导致页面能显示但不水合，编辑器与访谈全部失效 | TASK-006 |
| 2026-12-06 21:00 | frontend-agent | `components/features/InterviewPanel.tsx` | 本轮问题冻结在首次渲染：保存一条素材后不再换掉另外两题，避免未写完的答案丢失 | TASK-006 |
| 2026-12-06 21:05 | content-director-agent | `lib/standard/audit.ts`、`app/studio/actions.ts`、`lib/repo/writing.ts` | 审校结论改用中文条目名；章纲/访谈/加章补归属校验；插入返回空行时显式报错 | TASK-006 |
| 2026-12-06 21:20 | frontend-agent | `components/features/StageTabs.tsx`、`app/studio/[id]/outline/page.tsx`、`app/studio/[id]/export/page.tsx`、`app/studio/[id]/page.tsx` | 阶段导航补「交付」；章纲改为 04；导出与概览的字数都按「要点 + 正文」计算 | TASK-006 |
| 2026-12-06 21:25 | backend-agent | `app/layout.tsx`、`public/*` | 按品牌标准生成全套 PNG 图标、favicon、manifest 与离线 SW；图标写进 layout metadata，不留主屏回退 | TASK-006 |
| 2026-12-06 21:30 | backend-agent | `app/api/contact/route.ts`、`lib/validations/contact.ts`、`components/features/WelcomeCard.tsx`、`README.md` | 删除没有收件端的示例联系接口；清理示例注释；README 阶段编号与页面一致 | TASK-006 |
| 2026-12-07 08:15 | backend-agent | `middleware.ts`、`scripts/check-guest-entry.mjs`、`package.json` | 修复新访客会话丢失：原先在 response 上写 Set-Cookie 却返回另一个 NextResponse；改为同一个响应同时带改写后的 request 与 cookie，并加入口回归 `check:guest` | TASK-007 |
| 2026-12-07 08:25 | backend-agent | `lib/auth/token.ts`、`scripts/check-session-token.mjs`、`package.json`、`.env.example` | 按独立复审收紧会话安全：生产缺 SESSION_SECRET 时签发抛错、验签拒绝，不再静默接受裸 UUID；补 `check:token` 回归并声明 TEST_BASE_URL | TASK-007 |
| 2026-12-07 11:15 | content-director-agent | `README.md`、`LEDGER.md` | 交付前验证清单补 `check:token` / `check:guest` 与生产密钥要求；台账补记本次修复与复审 | TASK-007 |
| 2026-12-07 12:20 | frontend-agent | `app/standards/page.tsx`、`app/globals.css` | 出版标准页按用户选定的「审校仪器」方向改版：首屏为深色八条读数屏，下接八条详情/机械门禁/教练守则；页头页脚在该页跟随深色，不引入新组件库 | TASK-008 |
| 2026-12-07 13:10 | frontend-agent | `app/standards/page.tsx`、`app/globals.css` | 按独立视觉评审（7/10，NEEDS_CHANGES）修完五项：手机固定主动作、PASS/FAIL 状态与判据锚点、小字提亮放大、底部说明改为用户语言、门禁区改大读数面板 | TASK-008 |
| 2026-12-08 07:41 | frontend-agent | `DESIGN.md`、`app/**`、`components/**`、`lib/coach/engine.ts`、`LEDGER.md` | 新增「审校仪器」UI 设计规范，并把首页、关于、标准页、工作台及其子流程统一到仪器令牌与零圆角版式；清除分数示例与旧色值别名，补齐状态符号、危险按钮语义和响应式栅格；经独立复核关闭全部必须修项 | TASK-009 |
| 2026-12-09 16:20 | content-director-agent | `lib/standard/**`、`lib/coach/engine.ts`、`lib/repo/rules.ts`、`lib/repo/writing.ts`、`app/studio/**`、`app/api/export/[id]/route.ts`、`components/features/ChapterEditor.tsx`、`db/schema.sql`、`scripts/migrate.mjs`、`scripts/check-dynamic-rules.mjs`、`scripts/ts-test-loader.mjs`、`DESIGN.md`、`README.md`、`package.json`、`LEDGER.md` | 固定八条改为数据库驱动的作者规则库：预置规则仅首次种子化，按项目独立启停，作者可新增/修改/删除自定义规则并写人工证据；关闭规则不进门禁/朱批/追问/导出，零启用规则不再误报全过；判定读取、删书清关联全部加 ownerId 校验；`check:rules` 改为直连仓储与引擎的真实回归（8 组场景）；独立深审 4 项 Must Fix 与 4 项 Should Fix 全部处理 | TASK-010 |
| 2026-12-10 07:10 | content-director-agent | `lib/standard/book-rules.ts`（新增）、`lib/repo/rules.ts`、`lib/standard/rules.ts`、`lib/standard/audit.ts`、`app/studio/[id]/rules/page.tsx`、`scripts/check-dynamic-rules.mjs`、`README.md`、`LEDGER.md` | 阅读刘军强《写作是门手艺（修订版）》全书（十篇三十章 + 附录 36 条伴手礼），提炼 57 条规则成 `BOOK_RULES` 数据包；经 `ensureRuleLibrary` 补种进作者规则库，标记 builtIn 不可改名删除；新项目只默认启用 8 条核心规则，书中规则默认关闭、按书挑选；书中规则无机械检测器，不进门禁/朱批/追问，启用后由作者在审校页写证据判定；规则页按核心/书中/自定义分组，书中组折叠并标来源；`check:rules` 增补书中规则种子、默认关闭、显式启用、人工判定、不可改名删除场景；typecheck/构建/check(43-0-1)/guest/token/rules 全通过，生产会话抽验规则页 6 项全过 | TASK-011 |
| 2026-12-10 12:20 | content-director-agent | `docs/01-AI写作工具的产品定位与流程设计.md`（新增）、`docs/02-AI辅助写作产品设计文档.md`（新增）、`docs/README.md`（新增）、`docs/00-改造计划-L3.md`（新增）、`LEDGER.md` | 用户拍板把问稿按两份外部产品设计文档重构为 AI 原生思想写作工作台，放弃原「不代写」定位；两份原文逐字归档为长期项目文档（链接 12-17 过期）；按 oil 规范先 oil-explore 三路只读摸底（8 表/16 Action/三栏 Grid 可复用约 60%，拆除 CoachBrief 无正文字段等约束），再 oil-plan 出 L3 规格：P0 地基→P1 写作闭环→P2 知识接入→P3 风格增长→P4 合规打磨；独立挑刺结论 NEEDS_CHANGES，5 类事实/边界/矛盾问题全部修订；11 个待拍板项进 BLK-002，未拍板不派发实现 | TASK-012 |
| 2026-12-10 12:35 | content-director-agent | `docs/00-改造计划-L3.md`、`LEDGER.md` | 用户拍板 11 项产品决策：Q1 统一文档二 L0–L4 五级、Q2 免密钥默认+自备 Key、Q5 只保留新工作台（未采纳共存过渡推荐）、Q9 核心规则作者签字/书中与自定义规则允许 AI 按证据自判（未采纳全归作者推荐），Q3/Q4/Q6/Q7/Q8/Q10/Q11 按推荐；据 Q5 连带作废原 Q6「保留旧流程不回填」推荐，改为读取时映射+切换抽验+旧路由回退；据 Q9 拆分签字路径并写入导出标注；规格 2.2/2.3/3.4/4/8/9 节同步修订，状态改为开工就绪；BLK-002 关闭、TASK-013 解除阻塞 | TASK-013 |
| 2026-12-10 13:05 | content-director-agent | `lib/agent/types.ts`、`lib/agent/roles.ts`、`lib/llm/client.ts`、`lib/llm/quota.ts`、`lib/repo/conversation.ts`、`lib/coach/engine.ts`、`lib/coach/questions.ts`、`lib/standard/gates.ts`、`lib/standard/audit.ts`、`lib/db/schema.ts`、`db/schema.sql`、`scripts/migrate.mjs`、`app/studio/[id]/workbench/**`、`components/features/DriveControl.tsx`、`scripts/check-workbench.mjs`、`scripts/check-llm.mjs`、`app/standards/page.tsx`、`README.md`、`package.json`、`LEDGER.md` | 按 L3 规格完成 P0 地基：①拆「不代写」约束——CoachBrief 增可选 drafts（source+trace，空 trace 剔除）、QuestionItem 增可选角色/答案字段、COACH_CONSTITUTION 改为三原则、AI 腔/禁用符号在 L3/L4 降为 warn、框架句自动挡改判部件出现；②建数据底座——纯追加 10 张新表（含 llm_quotas/project_revisions），不动 8 张旧表，新增仓储全带 ownerId 归属校验，版本比对冲突不静默覆盖；③LLM 统一接口——keyless 走环境变量网关缺配置即降级、custom 自备 Key 不限额、空正文抛错不伪装、配额按 owner 每日上限；④六角色契约 + L0–L4 驾驶控件雏形 + workbench 骨架路由；⑤Q9 双签字路径（核心作者签字、非核心 AI 自判可推翻）。所有新参数默认保持旧行为，既有回归零破；三条新回归全过，生产构建与真实会话抽验通过。经两轮独立只读审查（首轮 NEEDS_CHANGES：任务并发 CAS、Q9 签字逻辑、知识源凭证泄露；次轮 NEEDS_CHANGES：推翻优先、AI 自判 source 校验、凭证明文落库），7 项全部修复并回归：update 改 CAS 版本条件、签字改为「机械 pass 前提+作者签字」且推翻优先、凭证改服务端 AES-256-GCM 加密（密钥由 SESSION_SECRET 派生）+ 列表显式列不含 credential；复核收敛 | TASK-013 |
| 2026-12-10 14:15 | content-director-agent | `lib/agent/intents.ts`、`lib/agent/handlers.ts`、`lib/agent/orchestrator.ts`（新增）、`app/api/chat/route.ts`（新增）、`components/features/ChatWorkspace.tsx`、`ChatComposer.tsx`、`ChatMessageCard.tsx`、`WorkPanel.tsx`、`WorkbenchShell.tsx`、`workbench-view.ts`（新增）、`app/studio/[id]/workbench/page.tsx`（改写）、`scripts/check-pipeline.mjs`、`scripts/check-pipeline-live.mjs`（新增）、`package.json`、`LEDGER.md` | 按 L3 规格完成 P1 智能写作闭环：①编排层——本地意图识别（审查/框架/起草/检索/默认捕捉）路由六角色，主编唯一默认对话对象、专业角色后台产出；作者原话先落库，素材卡 id 回填 trace；草稿只有 isDraft 成功段落才过 filterDrafts，缺 TRACE/引用不存在素材一律拒绝落库；②角色处理——思想教练从本工作台 idea_cards 轮转题库追问（不再错读旧 interviews）、结构编辑按素材 tag 排框架并落位、批判编辑用 checkChapter+buildBrief 逐章报未过项（证据落章节/规则 id、不给总分、不自判 pass）、写作编辑无模型/额度不足即降级人工草稿模式不伪造正文；③接口——POST /api/chat 路由内 requireOwnerId，SSE 逐条推消息 + done，断连吞错无未处理 rejection；④界面——三栏（创作导航/主对话/动态工作区）+ L0–L4 驾驶控件顶栏，四类来源分标签，消息与素材前后端联动；⑤Q5 旧章节直接读旧表映射不回填；⑥取消写 agent_tasks.status=cancelled、已落盘消息保留、未落盘生成丢弃。独立深审首轮 NEEDS_CHANGES 4 条 Must Fix（任务状态恒 done、SSE 断连未处理、思想教练读写表错配、降级说明带 trace 被当草稿）全部修复并二次只读复审 PASS，另修审查漏传 frameworkParts 与零规则误报。回归：typecheck / build / check(43-0-1) / rules / workbench / llm / pipeline(11 项) / guest / token / pipeline-live（真实签名会话建书→工作台→群聊 SSE→落库角色链）全过，测试数据已清理 | TASK-014 |
| 2026-12-10 14:40 | content-director-agent | `lib/agent/research.ts`（新增）、`lib/agent/handlers.ts`、`lib/agent/orchestrator.ts`、`lib/repo/conversation.ts`、`app/api/knowledge/route.ts`（新增）、`app/studio/[id]/knowledge/page.tsx`（新增）、`components/features/KnowledgeForm.tsx`、`KnowledgePanel.tsx`（新增）、`WorkPanel.tsx`、`WorkbenchShell.tsx`、`StageTabs.tsx`、`scripts/check-research.mjs`、`check-research-live.mjs`（新增）、`package.json`、`LEDGER.md` | 按 L3 规格完成 P2 个人知识接入：①检索层——确定性本地检索（中文 2-gram 分词 + 切段 + 显式反证提取），不调 LLM、模型没接入也能检索、命中逐条指回知识源 id；来源纪律 paste/file=knowledge、api=external，无库/无命中如实说不伪造引用，反证只认作者显式标注不靠转折词猜；②接口——`/api/knowledge` GET 列出/POST 登记/DELETE 撤销，路由内 requireOwnerId，粘贴/文件（前端读纯文本带扩展名+MIME+2MB+NUL 防护）/最小 API 登记，凭证 addKnowledgeSource 服务端 AES-256-GCM 加密、响应与安全视图显式列字段不含 credential、撤销即清凭证禁用；③编排打通——研究员命中经 handlers→orchestrator→addIdeaCard 逐层透传 source/sourceRef/supports/counter 落素材卡，重复检索按内容去重不灌库，撤销源后其历史卡不再被检索但卡本身保留（思想资产不物理删）；④界面——工作台左栏与 StageTabs 加知识库入口，独立知识库页登记/列表/撤销，右栏观点卡按四类来源标签展示出处、论点与反证。独立深审首轮 NEEDS_CHANGES 5 条 Must Fix（撤销源历史卡仍被检索、反证把转折词当标注、api 类型 UI 无内容输入导致 external 永不命中、文件上传无防护、测试手工落卡未验编排透传）全部修复；二次复审指出 6b 未真落卡即撤销，补为 runTurn 真落卡→撤销→验不再检索且卡保留，三次复审 PASS；顺带清理 publicSources 死代码、handlers/WorkPanel 复用 SOURCE_LABELS、KnowledgePanel DELETE 加 try/catch。回归：typecheck / build / check(43-0-1) / rules / workbench / llm / pipeline / research(9 项) / guest / token / research-live（真实签名会话：知识库页→粘贴+API 登记凭证不外泄→GET 无密文→群聊检索命中带出处→落卡带反证→DELETE 撤销清凭证）全过，测试数据已清理 | TASK-015 |
| 2026-12-10 15:44 | content-director-agent | `docs/00-改造计划-L3.md`、`LEDGER.md` | 用户拍板 P4 两项改判：①Q3 从「深青黑单主题」改为「黑白双色双主题」（黑天沿用审校仪器、白天另出浅色令牌，同一组 `--inst-*` 两套取值，设置页切换 + `prefers-color-scheme` 默认）；②Q4 从「神经语音可选+单主题豁免」改为「七条本期全补齐、神经语音本期做掉」。规格 3.3/5/8 节同步改写；TASK-017 转进行中、BLK-003 扩到 layout metadata/Header/关于页；P4 另清偿 DEBT-005~010 | TASK-017 |
| 2026-12-10 17:20 | content-director-agent | `app/globals.css`、`lib/preferences.ts`、`lib/speech.ts`（新增）、`app/layout.tsx`、`components/features/{Speech,PreferencesPanel,LlmSettingsPanel,MetricsImport}.tsx`（新增）、`app/settings/**`（新增）、`lib/repo/llm-settings.ts`（新增）、`lib/db/schema.ts`/`db/schema.sql`/`scripts/migrate.mjs`（追加 llm_settings 表）、`lib/llm/quota.ts`、`lib/agent/handlers.ts`、`lib/repo/{conversation,growth}.ts`、`lib/agent/metrics-import.ts`（新增）、`app/api/{chat,knowledge}/route.ts`、`app/api/works/[workId]/{route,experiments/route,retrospective/route}.ts`、`components/features/{ChatComposer,ChatMessageCard,WorkDetailPanel}.tsx`、`components/layout/{Header,Footer}.tsx`、`app/about/page.tsx`、`README.md`、`DESIGN.md`、`package.json`、`scripts/{check-polish,check-polish-live,check-growth}.mjs`、`LEDGER.md` | 按 L3 规格完成 P4 打磨与合规：①用户改判 Q3/Q4 为黑白双色双主题 + 神经语音本期做，规格第 8 节同步；②主题令牌 `:root` 黑天 + `[data-theme='light']` 白天同一组 `--inst-*` 两套取值，首屏 bootstrap 脚本防闪烁（严格白名单解析、防注入），viewport 禁双指缩放，metadata 双 themeColor；③字号调节用 `zoom: var(--font-scale)` 全域生效，设置页提供主题/字号控件；④神经语音走 Web Speech API：朗读优先筛 neural 音色，挑不到返回 null 走文本回退绝不退回机械音，语音识别原话归一、拒绝/不可用回退键盘、可停止且卸载清理；⑤自备 Key 落 `llm_settings` 新表（ownerId 主键，AES-256-GCM 服务端加密，安全视图不含明文/密文），chat/retrospective 经 `resolveOwnerConfig` 取用且 DB 异常回落 keyless；⑥清偿 DEBT-005~010（自备 Key、额度退还、驾驶 CAS+stage、API 层文件防护、实验 workId 归属、CSV/JSON 批量导入上限 500 条且来源恒 file）；⑦README/DESIGN/关于页/页头页脚/package 描述全文去「不代写」，三条不变纪律保留；新增 `check:polish` 与 `check:polish:live` 真回归。独立深审首轮 2 Must Fix（换地址保留旧 Key 会外泄、CAS 版本不自增形同虚设）+ 8 Should Fix 全修；二次复审发现 2 条新 Must Fix（语音识别中按钮 disabled 导致停止分支不可达、zoom 技术债未落账）全修；第三次复审 PASS。回归：typecheck / build / check(43-0-1，唯一 WARN 为既有 DEBT-001) / rules / workbench / llm / pipeline / research / growth / polish 全过，polish-live（真实签名会话：设置页→双主题首屏脚本→加密 Key 不外泄→CSV 真落库→跨作品实验拒绝）全过；Chrome headless 1440×1000 黑白两套截图确认无重叠/对比度问题；audit_ui.py 高危命中经逐条定位均为既有债务或合理设计，未为刷分改坏既有视觉 | TASK-017 |
| 2026-12-10 16:27 | content-director-agent | `docs/03-写作规则消融实验系统.md`（新增，逐字归档）、`docs/04-消融实验-P5规格.md`（新增）、`docs/README.md`、`docs/00-改造计划-L3.md`、`LEDGER.md` | 用户追加第三份产品规划并要求「加进系统，先摸底再出计划，与已有计划融合」：①按 oil-explore 两路轻量只读摸底（规则库/版本/编辑器 + Agent编排/增长实验/驾驶等级/三栏UI），主线程交叉核验，确认四个硬缺口（无内容快照、`growth_experiments` 不含对照版本、起草 chapterIdx 硬编码不能复用、规则来源四类无结构化字段）与两处待决（判定表单行无版本、四处「不代写」残留）；②新文档逐字归档为 `docs/03`，定位为 L3 主路线的 P5 而非另起体系；③写 `docs/04` P5 规格：V1 范围（单规则消融/双栏对照/四维独立评价/原稿只读+CAS 回滚/历史偏好/导出），明确 V2/V3 不做项；新增四表设计（experiments/versions/evaluations/preferences，全带 ownerId+projectId+CAS/唯一键）；规则来源四类用 `origin` 受控前缀 + 新 `ruleMeta` 表承载 13 字段，不 ALTER 旧表；原稿应用改专用 `applyAblationAction` 弃用盲写的 `saveChapterAction`；Q9 核心规则签字权不受 AI 评价影响；④独立只读挑刺结论 NEEDS_CHANGES，7 类 Must Fix（行号错/表不闭合/回滚不可靠/越权语义/origin 迁移/需求漏项/Q9 混淆）+ Should Fix 全修并写入规格第 7 节；⑤决策 Q12–Q14 顺延 L3 的 Q1–Q11，写入 BLK-004，未拍板不派发实现 | TASK-018 |
| 2026-12-10 16:35 | content-director-agent | `docs/04-消融实验-P5规格.md`、`docs/README.md`、`LEDGER.md` | 用户拍板 P5 三项决策：Q12=A 入口放规则页「历史实验」+ 章节右栏条件提示、不加顶级标签；Q13=A 复用批判编辑做后台差异分析、主编统一回报，不动六角色枚举；Q14=A V1 只做确定性条件提示、不调 LLM 判定。三项均按推荐执行，规格第 8/9 节改为「已拍板、开工就绪」，docs/README 状态同步；BLK-004 关闭、TASK-019 解除阻塞。本行仅文档，未动代码 | TASK-018 |
| 2026-12-10 15:30 | content-director-agent | `lib/repo/growth.ts`（新增）、`lib/repo/conversation.ts`（拆出 P3 段回退 356 行）、`lib/agent/dna.ts`、`lib/agent/retrospective.ts`（新增）、`app/api/dna/route.ts`、`app/api/works/route.ts`、`app/api/works/[workId]/route.ts`、`app/api/works/[workId]/retrospective/route.ts`、`app/api/works/[workId]/experiments/route.ts`、`app/studio/[id]/dna/page.tsx`、`app/studio/[id]/growth/page.tsx`、`components/features/DnaPanel.tsx`、`GrowthPanel.tsx`、`WorkDetailPanel.tsx`、`growth-view.ts`（新增）、`StageTabs.tsx`、`WorkbenchShell.tsx`、`scripts/check-growth.mjs`、`check-growth-live.mjs`（新增）、`package.json`、`LEDGER.md` | 按 L3 规格完成 P3 风格与增长：①写作 DNA——`lib/agent/dna.ts` 确定性统计五维（语言习惯/表达方式/文章结构/思想特点/个人特色），全部从作者正文与 source=user 素材卡计算，样本不足明说、证据可数、不聚合总分；修掉中文正则 `\b` 单词边界导致表达标记永不命中的缺陷；②仓储——四表仓储从 conversation.ts 拆到独立 growth.ts（conversation 回退 356 行，消除文件膨胀告警），全部带 ownerId 归属校验；③接口——`/api/dna` GET 取画像/POST 从作者正文重算，`/api/works` 列/建档（摘要用 bookStats 客观统计），`/api/works/[workId]` 详情/补录指标（source 只认 manual|file），`/api/works/[workId]/retrospective` AI 复盘 + 反向沉淀，`/api/works/[workId]/experiments` 单变量实验；④数据纪律——指标来源只认 manual/file（ai 被拒），AI 复盘只用真实补录数字、无数据如实说无法复盘且不扣额度、模型未配/额度不足/调用失败降级为客观摘要不冒充 AI 分析；新增数字白名单硬闸门（`containsFabricatedNumber`），模型输出含未补录百分比/大数即降级不采纳，不靠提示词自觉；复盘结论只在非降级时反向沉淀为 source=ai 素材卡（带 work 出处）；⑤增长实验一次只测一个变量（中文连接词和/与/及及标点分隔都拦，不依赖空格）；⑥界面——DNA 五维面板（明确读数非水平分、无总分）+ 作品增长中心（档案/补录/复盘/实验），StageTabs 与工作台左栏加入口。独立深审首轮 NEEDS_CHANGES 3 条 Must Fix（中文多变量绕过、指标来源默认标手动补录不够诚实、模型输出编造数字未校验）全部修复并补断言；二次复审发现额度耗尽 reason 不可达，改为额度耗尽直接标「额度不足」；三次复审 PASS；另修无数据不写 retrospective 避免误显已复盘、DnaPanel 零特征误报。回归：typecheck / build / check(43-0-1) / rules / workbench / llm / pipeline / research / growth(12 项) / guest / token 全过，growth-live（真实签名会话：DNA 页→空档重算→增长页→建档→补录→复盘降级→单变量实验建立/多变量拒绝→越权 404）7 项全过，测试数据已清理 | TASK-016 |

| 2026-12-10 18:05 | content-director-agent | `lib/db/schema.ts`、`db/schema.sql`、`scripts/migrate.mjs`、`lib/repo/ablation.ts`、`lib/repo/rules.ts`、`lib/agent/ablation.ts`、`lib/validations/writing.ts`、`app/studio/actions.ts`、`app/api/ablation/**`（新增）、`app/api/chat/route.ts`、`app/studio/[id]/rules/page.tsx`、`app/studio/[id]/chapter/[chapterId]/page.tsx`、`app/studio/[id]/ablation/**`（新增）、`components/features/{AblationCompare,AblationEvaluations,AblationList,ablation-diff,ablation-view}.tsx`（新增）、`ChapterEditor.tsx`、`ChatWorkspace.tsx`、`app/globals.css`、`package.json`、`scripts/{check-ablation,check-ablation-live}.mjs`（新增）、`scripts/check-polish-live.mjs`、`LEDGER.md` | 按 Q12=A/Q13=A/Q14=A 完成 P5 消融实验 V1：①数据层纯追加 rule_meta + 四张实验表，旧库 ALTER 补 applied_variant 列，不动 8 旧表与 P0–P4 十表列；②规则来源四类受控前缀（种子 general:、自定义只许 custom:、预置旧值不覆盖），ruleMeta 有写入表单并在规则页逐规则显示场景/预期/副作用/优先级；③建实验生成 A 原稿快照 + B 独立副本，草稿必须 source=ai+trace 才落库；④对照页双栏同步滚动、句段差异高亮、只看修改、A/B 切换、偏好 A/B、四维评价（writing/reading/author/reach）、应用到正文/回滚/导出；⑤原稿只在 apply/restore 专用 CAS 路径改动，apply 前同事务留 A-applied-before 快照并带 trace，applied_variant 事务内更新，刷新后仍可回滚；⑥作者偏好只由 preference 写入 decidedVariant 和 author 评价，complete 只标完成不回写偏好，多变量实验拒绝偏好与不可归因决策；⑦导出按 decidedVariant 回溯本次选择，不被同规则后续实验覆盖；⑧AI 差异分析复用批判编辑口吻、计入 owner 配额、失败/编造数字退还，附 model-opinion 与固定不确定性话术；⑨Q14 确定性提示走章节右栏与 SSE ablation-offer，L0 不打扰；⑩独立深审首轮 NEEDS_CHANGES 7 条 Must Fix（跨书章归属、多变量偏好、刷新后回滚、降级实验可记偏好、author 维度缺失、导出污染、AI 配额）与 2 条 Should Fix 全修，定向复审 PASS。回归：typecheck / build / check(43-0-1，唯一 WARN 为既有 DEBT-001) / guest / token / rules / workbench / llm / pipeline / research / growth / polish / ablation(14 项) 全过；pipeline/research/growth/polish live 全过；ablation-live 13 项（真实签名会话：跨书章 404→建实验快照→四维→偏好→complete 不覆盖→历史导出不污染→多变量拒绝→apply CAS→restore→导出）全过，测试数据已清理 | TASK-019 |

| 2026-12-10 20:22 | content-director-agent | `components/features/ServiceWorkerRegistrar.tsx`、`public/sw.js`、`scripts/check-polish.mjs`、`LEDGER.md` | 修复本地首页「Application error: a client-side exception has occurred while loading localhost」：两路独立只读诊断一致指向 Service Worker 旧缓存与 dev chunk/RSC 错配（干净 profile 零异常、首页 JS 全 200、服务端无错、污染缓存模拟未命中均与该判断一致）。先在 `check:polish` 加会失败的断言锁定缺陷，再在源头修：①开发态 `NODE_ENV !== 'production'` 不注册 SW，避免 HMR/重启后旧 runtime 配新 chunk；②SW 缓存版本 `wengao-v1`→`v2` 并在 activate 清除旧缓存；③`/_next/` 与页面导航改 network-first，品牌资产才 cache-first，API/RSC 一律网络，不再对所有 GET 永久缓存。验证：修复前 `check:polish` 因新断言失败，修复后通过；typecheck / check(43-0-1) / build 全过；CDP 复测旧 profile 缓存只剩 `wengao-v2`、页面零异常，全新 profile 在 dev 下 registrations=0、cacheKeys=[]、零异常 | — |

| 2026-12-10 21:09 | content-director-agent | `app/studio/new/page.tsx`、`app/studio/actions.ts`、`app/studio/[id]/workbench/page.tsx`、`scripts/check-guest-entry.mjs`、`LEDGER.md` | 按用户反馈「开题页要填的太多，用户不可能在开题时想清楚」简化开题主路径：①`/studio/new` 从 7 字段立项表改为只填工作名，默认「未命名稿子」，文案明确「剩下的边写边想」，不再要求命题/读者/承诺/模型类型/框架/边界；②`createProjectAction` 创建成功后直接跳 `/studio/<id>/workbench`，不再先跳 `/setup`；③完整 `ProjectForm` 保留在 `/studio/[id]/setup`，工作台顶部加轻量提示「地基还缺 N 项……不急着现在填」与「去补地基 →」入口，不阻断对话；④`check:guest` 加断言锁定开题页只有一个可见字段（title）且不出现旧七项字段。验证：typecheck / check(43 PASS / 0 FAIL / 1 WARN，唯一 WARN 为既有 DEBT-001) / build 通过；真实签名会话主路径 5 项全过（极简开题页可达→只提交工作名→创建后跳工作台→其余地基字段为空→工作台提示与 setup 完整表单均可进入），测试数据已清理 | TASK-020 |

| 2026-12-10 22:00 | content-director-agent | `docs/05-P6实施方案.md`、`docs/README.md`、`LEDGER.md` | 按用户 P6 长文规格写 L3 实施方案：分 P6-1~P6-5 五阶段（修确定性缺陷 / 真实 AI 与上下文 / 消融可信度 / 工程安全 / 体验验收），新增 WritingContext、AgentHandoff、llm_calls、ablation_provenance、ablation_conclusions、schema_migrations 六个概念与纯追加数据表。独立挑刺 NEEDS_CHANGES 9 条成立问题全修：projects.framework 列名不存在→framework_name/framework_parts、旧表无「已确认/未答/避免」字段→按真实列重述、append-only 与覆盖语义冲突→supersedes_id 旧快照保留、L0 不得写 Agent handoff、迁移加事务+advisory lock+checksum+生产先备份、结论状态不污染 P5 decidedVariant 偏好语义、注入 fetch 不证明真实 AI→明确标 PENDING、补 SSE/CSP/备份、重试复用 isRetryable 且 provenance 不改 CAS | TASK-021 |

| 2026-12-10 22:26 | content-director-agent | `components/features/WorkbenchShell.tsx`、`components/features/workbench-view.ts`、`app/studio/[id]/workbench/page.tsx`、`app/page.tsx`、`app/standards/page.tsx`、`public/manifest.webmanifest`、`app/api/export/[id]/route.ts`、`app/api/works/[workId]/retrospective/route.ts`、`components/features/{DnaPanel,ActionNotice,ProjectForm}.tsx`（ActionNotice 新增）、`app/not-found.tsx`（新增）、`app/studio/actions.ts`、`app/studio/page.tsx`、`app/studio/new/page.tsx`、`app/studio/[id]/{setup,rules,audit,outline,export,interview,page}.tsx`、`app/globals.css`、`.env.example`、`scripts/check-p6-1.mjs`（新增）、`package.json`、`LEDGER.md` | P6-1 修复现有确定性问题，按 `PROJECT_STATUS_REVIEW.md` 的 P1 清单逐项落地：①工作台章节导航从统一跳章纲改为跳对应 `/chapter/${id}`（ViewChapter 带真实 id 并在 workbench 页透传）；②首页/manifest/标准页/导出末行全量去「不代写」旧定位文案；③复盘路由补全配额退还：降级/异常/落库失败都退、一次请求最多退一次、退到 consume 当日、退款失败 console.error 留痕、`saved` 用实际落库布尔；④`.env.example` 补 LLM 免密钥变量声明且无真实 Key；⑤6 个项目页不存在时 `notFound()`（实测概览/rules/outline/audit 子路由均 404）；⑥新增 `ActionNotice` 统一反馈组件与 `redirectWithNotice` 助手，12 个关键 Server Action 成功/失败都有反馈（returnTo 只接受站内绝对路径、只回 pathname+search 防开放重定向），setup/rules/audit/outline 页接线且表单带 returnTo；⑦DNA 重算成功/失败分状态着色（错误珊瑚色、成功默认色）；⑧移动端主导航不再整组隐藏、页头高度放开避免两行导航溢出。回归：先写 `check:p6-1` 锁定 24 项失败再逐项修复，加强版（去掉 throw 假通过、补 12 action/ActionNotice 配对/404 子路由/开放重定向/退款跨日/DNA 双态）全绿；typecheck / check(42 PASS / 0 FAIL / 2 WARN) / build 通过；guest / token / rules / workbench / llm / pipeline / research / growth / polish / ablation 全过；dev 3000 与生产 3100 两种模式 HTTP 均全绿。oil-code-review 两轮：首轮 1 Must Fix（DNA 成功误用错误色）+4 Should Fix（退款异常路径/删章反馈/移动端高度/测试假通过）全修，复审 PASS | TASK-022 |

| 2026-12-10 22:53 | content-director-agent | `lib/db/schema.ts`、`db/migrations/0001_p6.sql`（新增）、`scripts/migrate.mjs`、`lib/repo/agent-context.ts`（新增）、`lib/agent/{writing-context,handoffs}.ts`（新增）、`lib/llm/invoke.ts`（新增）、`lib/agent/{orchestrator,handlers,intents}.ts`、`scripts/check-p6-2.mjs`（新增）、`package.json`、`LEDGER.md` | P6-2 真实 AI 与写作上下文：①三张纯追加表 writing_context_snapshots（append-only + supersedes_id 指向旧快照、旧快照与原话保留）/agent_handoffs（结构化交接、taskId 归属校验）/llm_calls（逐次审计、只写 prompt 哈希与用量、不存明文 Key 与完整 Prompt）；②迁移机制改为版本化：`migrate.mjs` 基线 + `db/migrations/*.sql` 按序执行，单事务 + advisory lock 串行化 + checksum 防篡改 + schema_migrations 记录，已应用版本跳过，生产连接串（含 `?host/port/hostaddr` 覆盖参数）拒绝 reset；③统一调用层 `invokeModel`：占用额度→有限重试（复用 isRetryable，只 rate/server/network）→逐次审计→失败退还，五类结果 unconfigured/call_failed/empty_content/business_invalid/success，markBusinessInvalid 追加审计行并幂等退款；④`WritingContext` 确定性组装目标/原话/核心观点/素材/反证/未决问题/避免表达/结构/检索/最近对话，每项带来源与 id、aiInferences 单列恒空、按任务裁剪、稳定哈希，正序预算保留最早观点；⑤`AgentHandoff` L1+ 每轮落一条主编→角色交接，L0 早退不写快照/交接；起草前核心观点为空则先追问不调模型（观点数不双计），观点/结构摘要并入主编说明不新增消息；⑥新 `resume` 意图「继续刚才的文章」由主编读最近快照与阶段恢复。回归：`check:p6-2` 真调仓储/引擎 6 组全绿（四表存在、append-only+supersedes 跨项目拒绝、handoff 归属、上下文来源/裁剪、invoke 五类结果+限流重试+逐次审计+无明文+业务拒绝退款幂等、resume+L1+快照/L0 不越界）；typecheck / build / check(42-0-2) / workbench / llm / pipeline / research / growth / polish / ablation / p6-1 全过。深审两轮：首轮 4 Must Fix（reset 绕过、business_invalid 空枚举、确认非门禁、handoff 未验证）+3 Should Fix 全修，复审观点顺序/双计/IPv6 白名单再修后 PASS。**真实模型凭证未配置，冒烟标 PENDING，未宣称真实 AI 通过** | TASK-023 |

| 2026-12-10 23:36 | content-director-agent | `lib/db/schema.ts`、`db/migrations/0002_p6.sql`（新增）、`lib/repo/ablation-evidence.ts`（新增）、`lib/agent/ablation.ts`、`app/api/ablation/route.ts`、`app/api/ablation/[experimentId]/route.ts`、`app/studio/[id]/ablation/[experimentId]/page.tsx`、`scripts/check-p6-3.mjs`（新增）、`scripts/migrate.mjs`、`package.json`、`LEDGER.md` | P6-3 消融实验可信度：①新增两张纯追加表 ablation_provenance（一实验一条）与 ablation_conclusions（owner+project+rule 主键，状态只前进 pending→preliminary→supported→long_term）走版本化迁移 0002；②`generateVariant` 返回 provenance（model/provider/promptHash/conditions/generationStatus，只存哈希与条件、不存完整 Prompt/Key），建实验路由写溯源，降级/失败如实标记且 ruleAfter.changes 不谎称规则已改；③结论由真实证据推进（非多变量完成实验+明确偏好），只升不降且不污染 P5 的 decidedVariant/rule_preferences；④实验详情展示本次生成条件、Prompt 哈希、规则改前改后、四维评价来源标签（AI 标 model-opinion）与结论状态；⑤溯源/结论审计查询失败不伪装 404，只有明确 NOT_FOUND 才 404。回归：`check:p6-3` 真调仓储/引擎 5 组全绿（迁移表存在、一实验一条+三元组归属+跨项目伪造拒绝+无明文、生成带溯源且降级如实、结论状态机只前进+阈值+证据不回退+并发安全、结论不污染 P5 偏好/decidedVariant）；typecheck / build / check(42-0-2) / workbench / llm / pipeline / research / growth / polish / ablation / p6-1 / p6-2 全过。oil-code-review 深审首轮 2 Must Fix（溯源 experimentId 未三元组校验、结论并发可倒退）+4 Should/Nit 全修，复审 PASS 后补真实跨项目实验 ID 断言与详情页错误分流。**真实模型未配置，消融 B 版生成仍走已有 chat 路径，未在报告宣称真实 AI 通过** | TASK-024 |

| 2026-12-10 23:53 | content-director-agent | `middleware.ts`、`next.config.ts`、`app/layout.tsx`、`scripts/backup.mjs`（新增）、`scripts/restore.mjs`（新增）、`scripts/check-p6-4.mjs`（新增）、`.github/workflows/p6.yml`（新增）、`.gitignore`、`package.json`、`LEDGER.md` | P6-4 工程与安全补强：①中间件对 `/api/` 写请求做同源校验（只信 Next 解析出的 host，拒绝伪造 X-Forwarded-Host）与 2MB content-length 上限；②CSP 改为每请求 nonce，去掉生产 `script-src 'unsafe-inline'`，nonce 同时写请求头供 SSR 打标、写响应头供浏览器校验；首屏偏好脚本显式带 nonce，全站 force-dynamic；③SSE 断连吞错与已落库消息保留纳入回归；④新增逻辑备份/恢复脚本：全表 JSON + 逐字节 SHA-256、表与列结构比对、外键拓扑排序、单事务恢复、生产库二次确认、`backups/` 进 `.gitignore`；本机临时库演练备份→迁移→恢复 30 表 / 2541 行一致，篡改备份被拒；⑤CI 新增 p6.yml：embedded-postgres → migrate → build → 起 3100 → 14 套回归，YAML 语法实检。回归：`check:p6-4` 真 HTTP 验证 CSP/nonce/跨站 403/超大 413/404 + 备份篡改拒绝；typecheck / build / check(42-0-2) / guest / token / rules / workbench / llm / pipeline / research / growth / polish / ablation / p6-1 / p6-2 / p6-3 全过。oil-code-review 深审首轮 1 Must（backups 未忽略）+6 Should 全修后复审 | TASK-025 |

| 2026-12-11 00:01 | content-director-agent | `middleware.ts`、`scripts/restore.mjs`、`scripts/check-p6-4.mjs`、`LEDGER.md` | P6-4 复审补强：同源判定补充「代理改写 Host 时需可信代理层处理」边界说明；restore 改为先逐字节校验再解析 JSON，校验用 Buffer 而非 utf8 字符串；`check:p6-4` 补非本机库恢复需二次确认的运行时断言；临时库再次完成 30 表 / 2541 行恢复演练。复审 PASS，无 Must Fix | TASK-025 |

| 2026-12-11 00:17 | content-director-agent | `lib/agent/intents.ts`、`scripts/check-p6-5.mjs`（新增）、`.github/workflows/p6.yml`、`package.json`、`LEDGER.md` | P6-5 产品体验验收：①真实签名会话走「起步→想法→追问→检索→框架→改观点→起草→审查→恢复→审校→导出」11 段，解析 SSE done 事件断言意图/角色/降级原因，检查观点卡、知识源命中与出处、章节正文导出；②桌面与移动端分别以 UA 访问工作台并做响应式 CSS 断言，明确标注为 UA+CSS 验收而非真机；③验收发现「找素材」在标签里有但意图正则未收录，已补进 research 模式（优先级仍在 review/outline/draft 之后）；④脚本清理 20 张项目表 + 7 张作者表，单表失败不中断且始终关连接。回归：`check:p6-5` 全绿（起草如实标记「模型未配置」降级，不宣称真实 AI 通过），typecheck / build / check(42-0-2) / pipeline / p6-1~p6-4 全过。深审首轮 3 P1+2 P2 全修，复审 PASS | TASK-026 |

| 2026-12-11 00:18 | content-director-agent | `docs/P6-ITERATION-REPORT.md`（新增）、`LEDGER.md` | 生成 P6 最终迭代报告：按五阶段列出实际完成功能、提交/文件清单、6 张新表与迁移保护、验证矩阵、真实模型 PENDING、未完成事项与 DEBT-012~016、下一阶段建议；明确区分「本地实现通过」「真实 AI 通过」「公网上线」三种状态，不提前宣称消融 V2/V3 与三路径统一。P6 全阶段收官 | TASK-026 |

## 4. 接口契约

### 备份与恢复（P6-4）

- 备份：`npm run db:backup` → `backups/wengao-<时间戳>.json` + 同名 `.sha256`。导出 public schema 全部表的行与列类型，不依赖本机 `pg_dump`；`backups/` 已加入 `.gitignore`，凭证密文绝不进仓库。
- 恢复：`node --env-file=.env.local scripts/restore.mjs --file backups/<备份>.json --i-know-this-overwrites`。先逐字节校验 checksum、比对表名与列名、按外键拓扑排序，再在单事务内 `TRUNCATE` + 插入；任一步失败 `ROLLBACK`。
- 生产恢复：目标库非本机回环地址时，还须显式 `ALLOW_PRODUCTION_RESTORE=1`，防止误操作打到线上。
- 迁移前顺序：**先备份 → 再迁移 → 最后验证行数**。迁移脚本本身在生产路径拒绝 `db:reset`。
- 本机演练结果（2026-12-10）：备份 30 表 / 2541 行；在临时库 `wengao_restore_test` 完成迁移 + 恢复，行数一致；篡改备份（尾部加空格）被校验和拒绝。

| 契约名 | 类型 / 定义位置 | 提供方 | 消费方 | 状态 | 备注 |
|---|---|---|---|---|---|
| `GateReport` | `lib/standard/gates.ts` | content-director-agent | 编辑器、概览、章纲、导出 | 已定稿 | 服务端与浏览器共用同一份纯函数，避免「看到的」和「存下的」不一致 |
| `StandardAuditItem` | `lib/standard/rules.ts` | content-director-agent | 审校页、`audits.items` 落库 | 已定稿 | `pass` 必须带 `evidence`，缺失按未通过处理 |
| `CoachBrief` | `lib/coach/engine.ts` | content-director-agent | 编辑器右栏、工作台 | 已定稿 | `verdict / marks / questions / next` + P0 新增 `drafts`（带 source+trace，空 trace 由 filterDrafts 剔除） |
| `QuestionItem` | `lib/coach/questions.ts` | content-director-agent | 访谈页、`interviews.tag` | 已定稿 | `tag` 与八类素材一一对应 |
| `ProjectRow` / `ChapterRow` | `lib/db/schema.ts` | backend-agent | 仓储层、页面 | 已定稿 | 迁移脚本 `db/schema.sql` 与 Drizzle 逐列对应 |
| `ActionResult` | `app/studio/actions.ts` | backend-agent | 客户端组件 | 已定稿 | `{ ok, message }`，失败原因直接给人看 |
| `RuleRecord` / `ProjectRule` / `RuleJudgment` | `lib/standard/rules.ts` | content-director-agent | 规则页、门禁、朱批、审校、导出 | 已定稿 | `id` 是稳定 key，`uuid` 才是表主键；人工判定按 uuid 关联；自定义规则没有机械判据 |
| `rules` / `project_rules` / `rule_judgments` 三表 | `lib/db/schema.ts`、`db/schema.sql` | backend-agent | `lib/repo/rules.ts` 及全部规则消费方 | 已定稿 | 规则归属作者、启停归属项目、判定归属项目；三类查询均带 ownerId 校验，迁移保留旧数据 |
| `BOOK_RULES` / `BOOK_RULE_ID_PREFIX` | `lib/standard/book-rules.ts` | content-director-agent | `lib/repo/rules.ts` 种子化、规则页分组 | 已定稿 | 57 条书中规则，key 前缀 `book-`；builtIn 不可改名删除；默认关闭、人工证据判定、无机械检测器 |
| `DriveLevel` / `DraftSuggestion` / `RuleSignature` / `AuditOptions` | `lib/agent/types.ts` | content-director-agent | 驾驶控件、朱批、审校、Agent 编排 | 已定稿 | L0–L4 五级；草稿必带 source+trace+role；核心规则签字归作者、非核心可 AI 自判可推翻 |
| `LLMConfig` / `chat()` / `QuotaStatus` | `lib/llm/client.ts`、`lib/llm/quota.ts` | content-director-agent | 后续 Agent 编排、设置页 | 已定稿 | keyless（环境变量网关，缺配置即降级）+ custom（自备 Key 不限额）；空正文抛错不伪装；配额按 owner 每日上限 |
| P0 十张新表 | `lib/db/schema.ts`、`db/schema.sql` | backend-agent | `lib/repo/conversation.ts`、`lib/llm/quota.ts` | 已定稿 | messages/agent_tasks/idea_cards/knowledge_sources/style_profiles/works/work_metrics/growth_experiments/llm_quotas/project_revisions；纯追加不改 8 张旧表，凭证密文不下发 |
| `TurnIntent` / `runTurn` / `TurnResult` | `lib/agent/intents.ts`、`lib/agent/orchestrator.ts` | content-director-agent | `/api/chat`、工作台前端 | 已定稿 | 意图 5 类；一轮返回 messages + addedIdeas + degraded + cancelled；取消写 status=cancelled；作者原话先落库 |
| `HandlerResult` / `HandlerContext` | `lib/agent/handlers.ts` | content-director-agent | `lib/agent/orchestrator.ts` | 已定稿 | 六角色结构化产出；仅 isDraft=true 的段落套 trace 闸门；降级说明 trace 为空、不冒充正文 |
| `POST /api/chat`（SSE） | `app/api/chat/route.ts` | content-director-agent | `components/features/ChatWorkspace.tsx` | 已定稿 | 路由内 requireOwnerId；event: message/done/error；断连吞错、已落库消息不受影响；Key 只从服务端 env 读 |
| `ViewMessage` / `ViewIdea` / `ViewChapter` / `WorkbenchView` | `components/features/workbench-view.ts` | content-director-agent | workbench 页面、ChatWorkspace、WorkPanel | 已定稿 | 日期序列化成字符串；四类来源标签在前端分列，不混写 |
| `ResearchHit` / `searchKnowledge` / `ResearchResult` | `lib/agent/research.ts` | content-director-agent | `handleResearch`、`/api/knowledge` | 已定稿 | 确定性检索；source 仅 knowledge/external；逐条带 sourceRef/supports/counter；撤销源的历史卡不检索；按 owner+project 归属隔离 |
| `GET/POST/DELETE /api/knowledge` | `app/api/knowledge/route.ts` | content-director-agent | `KnowledgePanel`、`KnowledgeForm` | 已定稿 | 路由内 requireOwnerId；kind=paste/file/api；凭证服务端加密、响应与安全视图不含 credential；DELETE 清凭证并禁用不物理删 |
| `DnaResult` / `computeDna` / `DNA_DIMENSIONS` | `lib/agent/dna.ts` | content-director-agent | `/api/dna`、`DnaPanel` | 已定稿 | 五维确定性统计，只算作者正文与 source=user 卡；样本不足明说、证据可数、不聚合总分 |
| `RetrospectiveResult` / `generateRetrospective` / `containsFabricatedNumber` | `lib/agent/retrospective.ts` | content-director-agent | `/api/works/[workId]/retrospective` | 已定稿 | 事实摘要只来自 manual/file 指标；数字白名单硬拦未补录数字；无数据/降级不冒充 AI 分析 |
| `GET/POST /api/dna`、`/api/works`、`/api/works/[workId]`、`/api/works/[workId]/retrospective`、`/api/works/[workId]/experiments` | `app/api/dna/route.ts`、`app/api/works/**` | content-director-agent | `DnaPanel`、`GrowthPanel`、`WorkDetailPanel` | 已定稿 | 路由内 requireOwnerId；仓储全带 ownerId 校验；指标 source 只认 manual|file；实验单变量；复盘无数据不落正文、非降级才反向沉淀 |
| 写作 DNA / 作品 / 指标 / 实验四表仓储 | `lib/repo/growth.ts` | content-director-agent | P3 接口与页面 | 已定稿 | 从 conversation.ts 拆出避免巨文件；全部带归属校验；指标/实验/复盘写路径先过 requireWork |
| 消融实验五表与 `applied_variant` | `lib/db/schema.ts`、`db/schema.sql`、`lib/repo/ablation.ts` | content-director-agent | P5 API、规则页、对照页 | 已定稿 | rule_meta/experiments/versions/evaluations/preferences 纯追加；apply/restore 在同一事务内 CAS 更新 applied_variant 且留快照；旧库用 ALTER ADD COLUMN IF NOT EXISTS 补列 |
| `ExperimentDesign` / `generateVariant` / `analyzeDifference` / `EVALUATION_DIMENSIONS` | `lib/agent/ablation.ts` | content-director-agent | `/api/ablation/**`、`ablation-offer` | 已定稿 | 单规则设计；B 版必须 source=ai+trace 才落库；AI 差异分析走批判编辑口吻、计 owner 配额、失败/编造数字退还；四维 writing/reading/author/reach 独立不给总分 |
| `GET/POST /api/ablation`、`GET/POST /api/ablation/[experimentId]`、`GET .../export` | `app/api/ablation/**` | content-director-agent | `AblationList`、`AblationCompare`、规则页 | 已定稿 | 路由内 requireOwnerId；跨书 chapterId 404；preference 写 decidedVariant 与 author 评价，complete 只标完成；多变量拒偏好；导出按 decidedVariant 回溯本次选择 |

契约变更流程：`改契约 → 台账登记 → 通知所有消费方 → 消费方同步 → 全量 tsc --noEmit 通过`

## 5. 请求、待决策与阻塞

> 项目内所有沟通——PM 派活、Agent 汇报、跨 Agent 请求、决策拍板——都写这一章。
> 不另建请求文档，也不另建回复文档。回复用 `Re-` 追加新行，不改写原请求行。

### 5.1 跨 Agent 请求（REQ）

| 编号 | 提出方 | 接收方 | 请求内容 | 提出时间 | 状态 | 回复 | 回复方 | 回复时间 |
|---|---|---|---|---|---|---|---|---|
| REQ-001 | content-director-agent | 运营方 | v1 采用匿名会话（浏览器即作者），是否需要账号体系与跨设备同步 | 2026-12-06 21:00 | 待回复 | — | — | — |
| REQ-002 | content-director-agent | 运营方 | 线上部署需要 Neon 连接串与域名；本地 `db:dev` 仅供开发，不可上生产 | 2026-12-06 21:00 | 待回复 | — | — | — |

状态流转：`待回复` → `已回复` → `已关闭`（提出方确认后关闭）。
开工前先扫本章，找接收方是自己的 `待回复` 请求——这是接收任务的唯一入口。

### 5.2 待决策与阻塞（BLK）

| 编号 | 问题 | 提出方 | 需要谁决策 | 状态 | 结论 |
|---|---|---|---|---|---|
| BLK-001 | 是否把「AI 腔命中位置」做成正文高亮（需要行内标记渲染），还是保持现在的命中清单 | frontend-agent | 运营方 | 待决策 | — |
| BLK-002 | 产品方向重构为 AI 原生思想写作工作台，L3 规格 `docs/00-改造计划-L3.md` 列出 11 个待拍板选择题（Q1–Q11），未拍板前不派发实现 | content-director-agent | 运营方 | 已关闭 | 2026-12-10 12:35 用户拍板：Q1 L0-L4 五级、Q2 免密钥+自备Key、Q5 只保留新工作台、Q9 核心作者签字/非核心 AI 可自判，其余按推荐。详见规格第 8 节 |
| BLK-003 | 方向重构后原「不代写」硬约束（README/DESIGN/layout metadata/Header/门禁）需同步改写；当前代码仍是旧定位，文档与代码短期不一致属预期 | content-director-agent | 运营方 | 已关闭 | 2026-12-10 17:20 P4 已全量改写：README 六阶段全文、DESIGN 硬约束/令牌/稿纸屏/验收清单、layout metadata、Header「02 不代写」入口、Footer、关于页、package.json description；代码侧 P0 已松绑。三条不变纪律（无依据不落库/不给总分/核心规则作者签字）保留 |
| BLK-004 | P5 消融实验三项产品决策：Q12 入口位置（规则页+章节提示 / 新增顶级标签）、Q13 实验分析角色（复用批判编辑 / 新增第 7 Agent）、Q14 V1 自动发现（确定性条件 / LLM 判定） | content-director-agent | 运营方 | 已关闭 | 2026-12-10 用户三项全部按推荐拍板：Q12=A（规则页+章节提示、不加顶级标签）、Q13=A（复用批判编辑、不动六角色枚举）、Q14=A（只做确定性提示、不调 LLM）；详见 `docs/04` 第 8 节，TASK-019 解除阻塞 |

## 6. Agent 交接记录

> 任务转手时填写。禁止口头交接。

| 时间 | 从 | 交给 | 已完成 | 未完成 | 已知问题 | 下一步动作 |
|---|---|---|---|---|---|---|
| 2026-12-06 21:10 | content-director-agent | 待指派（运维） | v1 全链路可跑通，本地 Postgres 验证通过 | 线上部署、Neon 连接串、PNG 图标 | 见第 7 章技术债 | 按 DEBT 清单排期；线上部署前先跑一次 `npm run build` 与自检 |

## 7. 技术债

> 自检的 WARN 项、已知不合规的存量代码、临时绕过方案，全部登记在这里。
> 不许「知道有问题但不写」——写下来才算被管理。处理完把状态改为「已清偿」并保留行。

| 编号 | 债务描述 | 来源（自检项 / 评审） | 影响 | 计划处理时间 | 状态 |
|---|---|---|---|---|---|
| DEBT-001 | `components/features/ChapterEditor.tsx`（367 行）、`ProjectForm.tsx`（232 行）超过 200 行建议值 | 自检「组件体积 ≤200 行」 | 单文件认知负担偏高，改动易冲突 | 下一轮拆成 `CoachPanel` / `GatePanel` / `ManuscriptField` | 待处理 |
| DEBT-002 | 缺 `apple-touch-icon.png` / `icon-192.png` / `icon-512.png`，目前只有矢量 logo | 自检「全套 PNG 图标」 | iOS 添加到主屏时图标可能回退 | 2026-12-06 已跑 `scripts/branding/make_icons.py` 与 `make_sw.py` | 已清偿 |
| DEBT-003 | 本地开发用 `embedded-postgres`（`npm run db:dev`），不是 Neon | 架构说明（非自检项） | 仅影响本机开发；生产必须用 `DATABASE_URL` 指向 Neon | 部署时切换 | 已说明，非缺陷 |
| DEBT-004 | 构建时若 `NODE_OPTIONS` 注入了文件系统沙箱 shim，webpack 缓存写入会失败 | 本机验证时发现（`Caching failed for pack`） | 只影响特定沙箱环境，不影响普通机器 | 用 `NODE_OPTIONS= npx next build` 绕过 | 已说明，非缺陷 |
| DEBT-005 | P1 群聊的 `/api/chat` 只从服务端 env 读 keyless 配置，未接设置页自备 Key（Q2 自备优先） | P1 独立深审 Should Fix | 自备 Key 用户在设置页填 Key 前，起草会走「模型未接入」降级；不影响闭环与既有回归 | P4：`llm_settings` 表 + 服务端加密仓储 + `/settings` 页；chat/retrospective 经 `resolveOwnerConfig` 取用，DB 失败回落 keyless | 已清偿 |
| DEBT-006 | 起草调用 `consumeQuota` 在 `chat` 之前，取消/模型失败时该次额度不退还 | P1 独立深审 Should Fix | keyless 用户取消或失败会多扣 1 次/天；配额上限 50/天，影响有限且提示可见 | P4：`refundQuota(owner, provider, day)` + handlers 一次占用只退一次、退款失败不覆盖原错、按 consume 当日退 | 已清偿 |
| DEBT-007 | `setDriveLevel` 走 blind update 无版本 CAS，stage 恒为 `conversation`；Q7「按阶段切换驾驶等级」未落地 | P1 独立深审 Should Fix | 多 Agent 同时切等级可能覆盖；当前工作台单人使用、任务层已有 CAS，风险低 | P4：UPDATE 内 version+1 且 WHERE version=expected，stage 按入参写入 | 已清偿 |
| DEBT-008 | `/api/knowledge` 的文件大小/类型/二进制防护只在前端 `KnowledgeForm` 做，直连 POST 可绕过（服务端仅 20 万字上限） | P2 独立深审 Should Fix | 直连 API 可塞入超长或乱码文本；正常 UI 路径已被前端拦住，且服务端有 20 万字上限与 ownerId 隔离，影响有限 | P4：API 层补 NUL/控制字符与 2MB 文本校验，与前端双保险 | 已清偿 |
| DEBT-009 | `app/api/works/[workId]/experiments` 的 PATCH 只按 experimentId+ownerId 校验，未核对 workId 归属，A 路径可改本人 B 作品的实验 | P3 独立深审 Should Fix | 都是作者自己的数据，无跨用户越权；仅路径语义不严 | P4：`updateGrowthExperiment` 的 workId 改必填并压进 SQL；路由先 `requireWork`；脚本补跨作品拒绝断言 | 已清偿 |
| DEBT-010 | P3 文件导入仅手动补录路径真正接通，「数据文件导入」未在增长中心实现文件解析（schema 的 source=file 已可接收） | P3 规格 vs 实现 | 用户需手动逐条补录，缺批量导入；不影响数据纪律与闭环 | P4：`lib/agent/metrics-import.ts` 解析 CSV/JSON（单次上限 500 条），`MetricsImport` UI + API import 分支，来源恒 file | 已清偿 |
| DEBT-011 | `globals.css` 字号调节用 `zoom: var(--font-scale)` 作用于 body：zoom 会新建包含块，可能影响 `position: fixed` 底栏与 `position: sticky` 粘性元素的定位基准；双主题 headless 截图（1440×1000）未见错位 | P4 独立深审 Should Fix #7 | 极端字号档位与窄屏固定底栏可能有视觉偏移；不影响数据、鉴权与内容纪律 | 后续改字号实现为根字号/em 体系并做窄屏真机回归 | 待处理（用户验收通过，P4 登记不修） |
| DEBT-012 | P6-2 的统一调用层 `invokeModel` 已接起草路径；P6-3 消融只新增 provenance 审计，生成仍走自身 chat+配额路径；复盘（retrospective.ts）亦未统一走 invokeModel | P6-2 规格 3.1「起草/消融/复盘统一 helper」 vs P6-3 实际实现 | 退款与审计口径在三条路径可能分化；P6-1 复盘退款与 P6-3 消融 provenance/退款均已验证，暂无线上数据风险 | 后续单独收敛复盘与消融到 invokeModel，不推倒已验证路径；收敛前报告中不宣称「三路径统一」 | 待处理（P6-3 登记延期，不影响本阶段交付） |
| DEBT-013 | 真实模型凭证未配置（LLM_KEYLESS_ENDPOINT/TOKEN 缺失，llm_settings 空），所有 AI 能力只验证到调用链/降级/重试，未做真实模型冒烟 | P6 规格「真实 AI」验收项 | 无法证明真实模型输出质量与端到端可用；界面与报告须标 PENDING，不得宣称「真实 AI 已通过」 | 待 REQ-002（Neon 连接串与域名）+ 真实凭证配置后补冒烟 | 待处理（持续阻塞，非代码缺陷） |
| DEBT-014 | nonce CSP 的 `style-src` 仍保留 `'unsafe-inline'` | 界面大量 React inline `style={{}}`，改用 nonce/哈希需逐处改 class | 样式注入面仍存在；脚本注入已由 nonce 收敛 | 后续把 inline style 收口到 CSS 变量/类名，再上 style nonce | 待处理（P6-4 深审登记，不影响脚本安全） |
| DEBT-015 | API 写请求只按 `content-length` 挡超大 body；chunked/缺失长度可绕过中间件，API 仍无全局频率限制 | P6-4 同源与体积护栏的实现边界 | 滥用者可用流式请求绕过 2MB 护栏；字段级 Zod 上限仍在 | 部署层（网关/账号体系）加请求体与频率限制；不要把当前护栏当成完整限流 | 待处理（P6-4 深审登记，需部署层配合） |
| DEBT-016 | nonce CSP 要求 `force-dynamic`，静态页优化与 CDN 缓存收益让出 | P6-4 全站动态渲染 | 首屏每次请求现渲染，吞吐与缓存效率低于静态生成 | 后续若上 CDN，评估 SRI 哈希 CSP 或按路由拆分静态/动态策略 | 待处理（P6-4 深审登记，功能与安全优先） |
