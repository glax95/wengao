# 开发台账 LEDGER

> 多 Agent 协作的单一事实来源。任何 Agent 动手前先读，交付后必写。
> 整个项目只保留这一份台账；变更记录只追加、不删除、不覆盖。
> 七章：模块所有权 / 任务看板 / 变更记录 / 接口契约 / 请求与阻塞 / 交接 / 技术债。

- 项目名称：问稿（wengao）
- 最后更新：`2026-12-10 13:05` by `content-director-agent`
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
| TASK-013 | 按 L3 规格 P0–P4 分阶段重构为 AI 原生思想写作工作台 | content-director-agent | 进行中（P0 已完成） | TASK-012 | 2026-12-10 13:05 |
| TASK-014 | P1 智能写作闭环：主对话空间、六 Agent 编排、素材流、动态工作区三栏 | 待派发 | 待办 | TASK-013 | 2026-12-10 13:05 |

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

## 4. 接口契约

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
| BLK-003 | 方向重构后原「不代写」硬约束（README/DESIGN/CoachBrief/门禁）需同步改写；当前代码仍是旧定位，文档与代码短期不一致属预期 | content-director-agent | 运营方 | 进行中 | P0 已处理代码侧（CoachBrief 松绑+来源纪律、AI 腔/框架句分级降级、COACH_CONSTITUTION 改写）与 README 头部/标准页 caption；DESIGN.md 与 README 六阶段全文改写留 P4 |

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
