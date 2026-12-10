# 问稿（wengao）开发现状审查报告

> 生成时间：2026-12-10（本地 GMT+8）  
> 审查对象：`/Users/gaoxing/WorkBuddy/2026-11-05-01-00-59/wengao`  
> 代码基线：`main` 分支提交 `2c906ba`（`feat: simplify new project flow to title only`）  
> 审查方式：只读源码/配置/数据库结构检查 + 本地构建 + 自动化回归 + 本地生产服务 HTTP 巡检  
> 重要声明：本报告只描述当前真实状态，不按规划文档倒推成果。未输出任何 API Key、Token、密钥或用户隐私内容。测试期间产生的临时数据均已清理，行数回到测试前基线。

---

## 一、产品基本信息

### 1.1 产品定位与目标用户

产品定位为 **AI 原生的思想写作工作台**，不再是早期规划中的「不代写」工具。产品目标是让用户像聊天一样说出零散想法，由六个 Agent 角色分工完成素材捕捉、追问、框架、起草、审查与导出；用户通过 L0–L4 驾驶等级决定 AI 接管多少。**但公开首页、manifest 和导出文件仍残留旧「不代写」文案，详见第九节 P1。**

- 核心目标用户：已有观点但难以组织成文章的个人作者、知识工作者、内容创作者。
- 当前身份体系：匿名浏览器作者编号（`wg_author` Cookie，HMAC 签名），**没有账号、登录、跨设备同步**（`LEDGER.md:140` REQ-001 待回复）。
- 主要使用场景：
  1. 聊天式捕捉观点、追问、生成框架与可溯源草稿；
  2. 按书配置规则库、逐条审校并导出 Markdown；
  3. 登记个人/API 知识源，检索素材并保留出处与反证；
  4. 写作 DNA 统计、作品指标补录与复盘；
  5. 对单条写作规则做 A/B 消融实验，形成个人偏好。

产品方向真源：`docs/01-AI写作工具的产品定位与流程设计.md`、`docs/02-AI辅助写作产品设计文档.md`、`docs/03-写作规则消融实验系统.md`；阶段规格：`docs/00-改造计划-L3.md`、`docs/04-消融实验-P5规格.md`。

### 1.2 当前整体架构

```text
浏览器
  ├─ Next.js App Router 页面（Server Components + 少量 Client Components）
  ├─ Server Actions（立项/章节/规则/审校/设置）
  └─ fetch：/api/chat（SSE）、/api/knowledge、/api/dna、/api/works、/api/ablation 等
服务端（同一 Next.js 进程）
  ├─ lib/agent/*      六角色定义、意图路由、LLM 起草、检索、DNA、复盘、消融
  ├─ lib/standard/*   规则引擎、机械门禁、审校、默认规则与书中规则
  ├─ lib/repo/*       Drizzle 仓储，承担 ownerId/projectId 归属校验
  ├─ lib/llm/*        OpenAI 兼容 chat/completions 统一客户端与配额
  ├─ lib/auth/*       匿名会话 Cookie 签发/验签
  └─ lib/crypto/*     凭证 AES-256-GCM 加解密
数据层
  └─ PostgreSQL（本地 embedded-postgres / 生产 Neon Serverless）
外部服务
  ├─ LLM：免密钥网关（env）或用户自备 OpenAI 兼容端点
  ├─ 浏览器 Web Speech API（神经语音朗读/听写，非服务端服务）
  └─ 无账号服务、无向量数据库、无支付/分析第三方 SDK
```

### 1.3 技术栈与实际版本

`package.json` 声明为范围，以下是本机实际安装版本（`npm ls --depth=0`）：

| 组件 | 实际版本 | 证据 |
|---|---|---|
| Next.js | 15.5.29 | `npm ls --depth=0`、`package-lock.json` |
| React / React DOM | 19.3.1 | 同上 |
| TypeScript | 5.9.3 | 同上 |
| Drizzle ORM | 0.38.4 | `package.json`、`npm ls` |
| Neon Serverless | 0.10.4 | `package.json`、`npm ls` |
| `pg` | 8.23.1 | `npm ls` |
| Zod | 3.25.76 | `package.json`、`npm ls` |
| ESLint | 9.39.5 | `npm ls` |
| Prettier | 3.10.2 | `npm ls` |
| embedded-postgres | 17.5.0-beta.15 | `npm ls`，仅本地开发 |

技术基线：Next.js 前后端一体全栈、App Router、严格 TypeScript、Zod 运行时校验、Drizzle + PostgreSQL。安全响应头集中在 `next.config.ts:15-54`；CSP 当前放行 `'unsafe-inline'`，开发额外放行 `'unsafe-eval'`，文件注释明确说明是为了让 Next.js RSC/启动脚本能水合，建议后续改 nonce。

### 1.4 部署方式与运行环境

- 本地开发：`npm run db:dev` 起 embedded-postgres（`.pgdata`），`npm run db:migrate` 建表，`npm run dev` 起页面；本机 3000 端口有开发服务在运行。
- 本地生产验证：本次审查另起 `PORT=3100 npm run start`，跑完端到端回归后已停止；测试后数据库行数回到基线。
- 生产预期：`DATABASE_URL` 指向 Neon，`SESSION_SECRET` 必配；`README.md:73` 说明 `db:dev` 不参与部署。
- **公网部署状态：未实现**。仓库无 `git remote`、无部署脚本；`LEDGER.md:141` REQ-002「线上部署需要 Neon 连接串与域名」仍为待回复。当前没有可访问公网链接，真实用户无法使用。

---

## 二、功能实现清单

状态定义：**已完整实现**（前后端逻辑完整，实际可运行）、**部分实现**（核心流程存在但有缺失）、**仅有界面**（有 UI 无真实业务逻辑）、**模拟实现**（假数据/固定内容/模拟响应）、**未实现**（尚未开发）。

| 功能模块 | 功能点 | 当前实现情况 | 实现方式 | 是否真实可用 | 存在的问题 |
|---|---|---|---|---|---|
| 会话与归属 | 匿名作者 Cookie、签发/验签 | 已完整实现 | `lib/auth/session.ts`、`middleware.ts`、`lib/auth/token.ts:34-62` HMAC SHA-256 | 是（生产缺密钥会拒绝） | 开发态允许无签名裸编号（`token.ts:56-59`），依赖生产配置正确 |
| 开题 | 只填工作名创建稿子 | 已完整实现 | `app/studio/new/page.tsx` → `createProjectAction`（`app/studio/actions.ts:46-69`）→ 工作台 | 是，真实 HTTP 表单提交验证通过 | 完整 7 字段表单移入 `/studio/[id]/setup`；README 仍写旧路径语义 |
| 立项 | 命题/读者/承诺/模型/框架/边界 | 已完整实现 | `ProjectForm` + `saveProjectAction`（`actions.ts:73-90`） | 是 | 组件 232 行，登记为 DEBT-001 |
| 工作台 | 三栏布局、左导航、右工作区 | 已完整实现 | `WorkbenchShell.tsx` + `ChatWorkspace` + `WorkPanel` | 是 | 左导航章节链接全部指向 `/outline` 而非对应章节（`WorkbenchShell.tsx:49-55`），与概览页正确链接（`app/studio/[id]/page.tsx:121-124`）冲突 |
| 驾驶等级 | L0–L4 切换与版本 CAS | 已完整实现 | `DriveControl`、`project_revisions`、`conversation.ts` CAS | 是 | L0 无 Agent；等级按项目而非按阶段持久化，stage 字段已支持但 UI 未做阶段化切换 |
| 群聊 | 作者/主编/角色消息 SSE | 已完整实现（消息级） | `POST /api/chat`（`route.ts:31-137`）→ `runTurn`（`orchestrator.ts:76-234`） | 是 | 是消息级流式，不是 token 级流式；断连不发 done，需刷新读库 |
| Agent 编排 | 六角色定义与路由 | 部分实现 | `roles.ts:49-104`、`intents.ts`、`orchestrator.ts:113-167` | 部分 | 一轮只路由一个角色，无 Agent 间消息传递/结果互传；`agent_tasks` 记录任务但由编排层统一落库 |
| 思想教练 | 追问、原话素材化 | 已完整实现 | `handlers.ts` + `idea_cards`，确定性题库 | 是 | 追问读本工作台 `idea_cards`，不读旧 `interviews`，符合 Q5 决策 |
| 素材与来源 | 四类来源标签、trace 闸门 | 已完整实现 | `filterDrafts`、`SOURCE_DISCIPLINE`、`addIdeaCard` | 是 | 草稿 trace 必须非空；降级说明 trace 为空，不冒充 AI 草稿 |
| 章节写作 | 编辑、自动保存、门禁读数 | 已完整实现 | `ChapterEditor.tsx` → `saveChapterAction`（`actions.ts:117-143`） | 是 | 组件 379 行；工作台章节入口错链（见上） |
| 规则库 | 8 核心 + 57 书中 + 自定义，按书启停 | 已完整实现 | `lib/standard/book-rules.ts`（648 行）、`lib/repo/rules.ts` | 是 | 预置规则不可改名/删除；书中规则默认关闭、无机械检测器、只认人工证据 |
| 审校 | 逐条判定、核心规则作者签字 | 已完整实现 | `auditBook`/`applySignatures`、`audit/page.tsx` | 是 | 不给总分；机械 fail 不被作者签字翻案 |
| 导出 | Markdown 导出、附规则与门禁汇总 | 已完整实现 | `GET /api/export/[id]`（`route.ts:24-91`） | 是 | 末行仍写「未代写任何一句」（`route.ts:80`），与 AI 原生定位和消融实验应用路径冲突 |
| 公开定位 | 首页/PWA/标准页对外文案 | 部分实现 | `app/page.tsx:81,92,107,221`、`public/manifest.webmanifest:4`、`app/standards/page.tsx:202` | 是（可访问） | 首页仍写「不代写」「NO GHOSTWRITING」「不代写一个字」，manifest 描述仍是旧定位，与当前产品方向直接冲突 |
| 知识库 | 粘贴/文件/API 源登记、凭证加密、撤销 | 已完整实现 | `/api/knowledge`、`lib/agent/research.ts`、`lib/crypto/secret.ts` | 是 | API 类型仅登记连接与摘要，**不实时拉取外部内容**（P2 边界）；撤销=禁用+清凭证，历史卡保留但不再检索 |
| 知识检索 | 中文 2-gram/英文词命中、切段、反证提取 | 部分实现 | `lib/agent/research.ts` 确定性检索 | 是（本地检索） | 不是向量检索，不是 RAG；无 embedding 表；反证只认作者显式「反证/反例/不适用」标注 |
| 写作 DNA | 五维确定性统计 | 已完整实现 | `lib/agent/dna.ts` + `/api/dna` | 是 | 只算作者正文与 `source=user` 卡；样本不足明说、不聚合总分 |
| 作品增长 | 建档、指标补录、CSV/JSON 导入、单变量实验 | 部分实现 | `/api/works/**`、`lib/agent/metrics-import.ts` | 部分 | 指标只来自 manual/file；无平台数据自动同步；实验仅单变量 |
| AI 复盘 | 数字白名单、失败降级、反向沉淀 | 部分实现 | `/api/works/[workId]/retrospective/route.ts`、`retrospective.ts` | 部分 | 扣额后若模型失败/编造数字，只降级不退款（`route.ts:45-56`、`retrospective.ts:109-127`） |
| 消融实验 V1 | A/B 快照、四维评价、应用/回滚、偏好、导出 | 已完整实现 | `lib/repo/ablation.ts`、`lib/agent/ablation.ts`、`/api/ablation/**` | 是 | 原稿只读；apply/restore 用 CAS + 同事务快照；导出按本次 `decidedVariant` 回溯。V2/V3 未实现 |
| 双主题/字号 | 黑天/白天两套 `--inst-*`、字号三档 | 已完整实现 | `globals.css`、`PreferencesPanel.tsx`、`layout.tsx:62` | 是 | 字号用 `zoom`，可能影响 fixed/sticky（DEBT-011） |
| 神经语音 | 朗读与听写，挑不到 neural 音色则不冒充 | 已完整实现 | `lib/speech.ts`、`Speech.tsx` | 是 | 依赖浏览器 Web Speech API 支持 |
| 自备 Key | 设置页填端点/Key/模型，服务端加密 | 已完整实现 | `app/settings/actions.ts`、`lib/repo/llm-settings.ts` | 是 | 响应只返回安全视图；换 Base URL 留空 Key 被仓储层拒绝 |
| PWA | manifest、图标、Service Worker | 部分实现 | `public/manifest.webmanifest`、`public/sw.js`、`ServiceWorkerRegistrar.tsx` | 部分 | dev 不注册 SW；生产导航/_next 网络优先。manifest 主题色与 layout 双主题不一致；线上主屏安装未实测 |
| 账号/跨设备同步 | 邮箱/手机号/云端账号 | 未实现 | 无 | 否 | REQ-001 待回复 |
| 向量检索/RAG | embedding、向量库、重排 | 未实现 | 无 | 否 | 当前仅关键词命中 |
| 公网部署 | 域名、Neon、线上发布 | 未实现 | 无 | 否 | REQ-002 待回复 |
| 自动化测试 | 单元/组件/E2E | 部分实现 | 10 个本地 check 脚本 + 5 个 live 脚本 + 静态标准检查 | 部分 | 无 `*.test.*`/`*.spec.*` 文件；CI 未跑 build 与业务回归 |

---

## 三、核心业务流程

### 流程 1：开题 → 工作台群聊 → 素材/草稿

1. **入口**：用户从首页进入 `/studio/new`。当前页面只显示「工作名」一个字段，默认「未命名稿子」（`app/studio/new/page.tsx`）。
2. **操作**：提交工作名；`createProjectAction` 用 `projectDraftSchema` 校验，其余字段走 Zod 默认值，落库后跳转到 `/studio/<id>/workbench`（`app/studio/actions.ts:46-69`）。
3. **前端调用**：工作台三栏外壳 `WorkbenchShell` 挂载 `ChatWorkspace`；用户输入后 `fetch('/api/chat')`（`ChatWorkspace.tsx:47`）。
4. **后端处理**：`POST /api/chat` 路由内 `requireOwnerId()`，Zod 校验 projectId/text（`route.ts:26-40`）；`runTurn` 校验归属、读 `project_revisions` 驾驶等级、落作者原话、建 `agent_tasks`、按 `detectIntent` 路由到一个角色（`orchestrator.ts:76-167`）。
5. **存储/读取**：消息写 `messages`；素材写 `idea_cards`；草稿必须带有效 trace 才随消息落库；任务状态写 `agent_tasks`。
6. **AI 参与**：只有 `handleDraft` 调 `chat()`（`handlers.ts:311-321`），走 OpenAI 兼容 `/chat/completions`，默认模型 `deepseek-v4-flash`；意图识别、追问、框架、门禁、检索全为本地确定性逻辑。当前本地环境 **免密钥环境变量未配置、`llm_settings` 表无记录**，因此实际运行走「人工草稿模式」降级，不生成 AI 正文。
7. **结果**：作者看到主编路由消息与角色产出；右栏实时镜像素材；刷新后以数据库为准。若模型未接入，只得到如实降级说明，不会伪造正文。
8. **缺失**：无真实多 Agent 并行协作，聊天历史不进入起草 prompt（只注入素材卡），无跨会话记忆摘要。

### 流程 2：章节写作 → 门禁 → 审校 → 导出

1. **入口**：概览页 `/studio/[id]` 的章节卡片正确链接到 `/studio/[id]/chapter/[chapterId]`（`app/studio/[id]/page.tsx:121-124`）；工作台左栏同类入口却都链到 `/outline`（`WorkbenchShell.tsx:49-55`）。
2. **操作**：`ChapterEditor` 编辑正文/要点/删除缺口，自动保存。
3. **前端调用**：`saveChapterAction`（`actions.ts:117-143`）。
4. **后端处理**：`updateChapter` 带 ownerId；随后 `checkChapter` 用该书启用规则重跑机械门禁。
5. **存储/读取**：`chapters` 表；规则来自 `rules`/`project_rules`；人工证据来自 `rule_judgments`。
6. **AI 参与**：无。门禁与朱批是确定性规则引擎；核心规则即使机械 pass 也须作者签字（`applySignatures`）。
7. **结果**：章节保存、门禁未过项列表；审校页逐条判定；`GET /api/export/[id]` 拼装作者原文、规则块与审校汇总，返回 Markdown。
8. **缺失/问题**：导出文件末行仍保留旧定位文案「未代写任何一句」（`app/api/export/[id]/route.ts:80`）；公开首页与 manifest 也仍写「不代写」，工作台章节导航错链。

### 流程 3：知识源登记 → 研究员检索 → 素材落卡

1. **入口**：工作台左栏「知识库」→ `/studio/[id]/knowledge`。
2. **操作**：粘贴文本、上传纯文本，或登记 API 连接与凭证；可撤销。
3. **前端调用**：`KnowledgeForm.tsx:51` → `POST/GET/DELETE /api/knowledge`。
4. **后端处理**：路由内 `requireOwnerId()`，校验 projectId 归属（`route.ts:52-78`）；API 层拒绝 NUL/控制字符与 >2MB 文本（`:82-89`）；凭证 AES-256-GCM 加密落库；安全视图显式列字段，不返回密文（`:40-48`）。
5. **存储/读取**：`knowledge_sources` 表；检索时读取启用源，撤销源通过 `sourceRef` 过滤，历史素材卡保留。
6. **AI 参与**：无。研究员用中文 2-gram/英文词切分与段落命中算法（`lib/agent/research.ts`），反证只认作者显式标注。
7. **结果**：群聊中研究员回复带出处/论点/反证；命中落 `idea_cards` 并保留 `source=knowledge|external`。
8. **缺失**：API 源不实时拉取；无 embedding/向量库/重排，因此不是 RAG。

### 流程 4：规则消融实验 V1

1. **入口**：规则页「历史实验」入口或章节右栏确定性提示；L0 不提示（Q14=A）。
2. **操作**：选一条规则与章节建实验；系统生成 A 原稿快照与 B 独立副本。
3. **前端调用**：`AblationList`/`AblationCompare` → `/api/ablation` 与 `/api/ablation/[experimentId]`。
4. **后端处理**：`lib/agent/ablation.ts` 生成 B 版草稿，必须带有效 TRACE 才落库；`lib/repo/ablation.ts` 管理实验版本、评价与偏好。
5. **存储/读取**：`ablation_experiments/versions/evaluations/preferences`、`rule_meta`；原稿只在 apply/restore 专用 CAS 路径改动，同事务留 `A-applied-before` 快照，`applied_variant` 事务内更新。
6. **AI 参与**：生成 B 版调 `chat()`；差异分析复用批判编辑口吻并计 owner 配额（`ablation.ts:283-328`），失败或编造数字退还；无配置时降级。
7. **结果**：双栏对照、四维独立评价（writing/reading/author/reach）、作者偏好 A/B、应用到正文/回滚、JSON 导出。多变量实验拒偏好；`complete` 不回写偏好；导出按本次 `decidedVariant` 回溯。
8. **缺失**：V2 自动发现/组合/强度、V3 Playbook 与发布数据驱动暂缓。

### 流程 5：作品增长与 AI 复盘

1. **入口**：工作台左栏「增长中心」→ `/studio/[id]/growth`。
2. **操作**：从项目建档，手动补录指标或导入 CSV/JSON；点击复盘；创建单变量实验。
3. **前端调用**：`GrowthPanel`/`WorkDetailPanel` → `/api/works`、`/api/works/[workId]`、`/api/works/[workId]/retrospective`。
4. **后端处理**：所有路由 `requireOwnerId()`；指标来源只认 `manual|file`，AI 拒录；单变量实验校验中文连接词（不依赖 `\s` 边界）。
5. **存储/读取**：`works`、`work_metrics`、`growth_experiments`、`style_profiles`。
6. **AI 参与**：`generateRetrospective` 调模型，事实只来自补录指标；`containsFabricatedNumber` 硬闸门拦截未补录百分比/大数；非降级结论反向沉淀为 `source=ai` 素材卡。
7. **结果**：真实数据摘要 + 可选 AI 分析；无数据/无配置/编造数字时如实降级，不给总分。
8. **缺失/问题**：复盘路由在占额后失败/降级时不退款（`retrospective/route.ts:45-56`）；无平台数据自动同步。

---

## 四、AI 能力与 Agent 实现情况

### 4.1 实际接入的模型与服务

- **真实网络调用代码存在**：`lib/llm/client.ts:151-214` 的 `chat()` 用 `fetch` 请求 OpenAI 兼容 `<baseUrl>/chat/completions`，带 `Authorization: Bearer`，30 秒超时（`client.ts:159`），空正文抛错（`:190-191`），reasoning/thinking 片段不混入正文（`:119-136`）。
- **默认模型**：`DEFAULT_MODEL = 'deepseek-v4-flash'`（`client.ts:15`）。
- **两条通道**：
  - keyless：`LLM_KEYLESS_ENDPOINT` + `LLM_KEYLESS_TOKEN`，缺任一即 `resolveConfig()=null`（`client.ts:62-91`）。
  - BYOK：设置页填 Base URL/Key/Model，`llm_settings` 表 AES 加密保存，`resolveOwnerConfig` 解密后使用（`lib/repo/llm-settings.ts:91-101`）。
- **本环境实测状态**：`hasKeylessEndpoint=false`、`hasKeylessToken=false`，`llm_settings` 行数 0。因此本轮所有端到端脚本验证的是**降级路径**，没有成功调用任何外部模型。不能声称已验证真实模型返回质量。
- **无生产 Mock**：生产代码没有固定回复冒充 AI；降级文本如实说明「模型未接入/额度不足/调用失败」，且 trace 为空，不会被 `filterDrafts` 当草稿落库（`handlers.ts:276-306`、`orchestrator.ts:186-202`）。测试脚本用 `fetchImpl` 注入假响应，只用于回归。

### 4.2 系统提示词、角色定义与 Agent 分工

- `lib/agent/roles.ts:41-104` 定义六角色（主编、思想教练、研究员、结构编辑、写作编辑、批判编辑）及 `SOURCE_DISCIPLINE`；每角色有 duty/minLevel/canDraft/tools/principles。
- `systemPromptFor(role, level)` 生成角色提示词；起草时实际注入写作编辑提示词与素材卡（`handlers.ts:307-320`）。
- `orchestrator.ts:113-167` 按意图路由到**一个**目标角色；主编消息由 `chiefNote` 本地生成（`handlers.ts:352-363`）。
- **真实协作程度**：任务记录写 `agent_tasks`，但 Agent 之间不存在消息传递、互相调用或结果互传；所有结果由编排层统一落库。所谓「六 Agent 协作」目前更准确地说是「六角色提示词 + 单轮确定性路由」。
- 驾驶等级门禁真实生效：L0 无 Agent；等级不足时角色不介入并留痕（`orchestrator.ts:100-144`）。

### 4.3 上下文、历史与记忆

- 会话历史落 `messages`，按 ownerId/projectId 读取，工作台刷新后从数据库恢复。
- 起草 prompt 只注入 `idea_cards`，不注入完整聊天历史；没有跨会话摘要、长期记忆压缩或用户画像驱动 prompt。
- 写作 DNA 是确定性统计画像，不参与 Agent prompt 注入；增长复盘结论可反向落 `source=ai` 素材卡，间接成为后续起草素材。

### 4.4 知识库检索与 RAG

- `lib/agent/research.ts` 是本地确定性检索：中文 2-gram、英文词命中计数、段落切分、显式反证提取。
- 来源标签为 `knowledge`（粘贴/文件）与 `external`（API 登记），不混用 `user/ai`。
- **不是向量检索/RAG**：无 embedding 生成、无向量表、无相似度检索、无重排；API 源无实时拉取。

### 4.5 错误处理、超时、重试与成本

- 超时：`chat()` 默认 30 秒 abort；取消/预取消均抛 `aborted`。
- 错误分类：`unconfigured/config/auth/network/rate/server/empty/aborted`（`client.ts:35-54,108-117`）。
- 重试：`isRetryable` 仅定义于 `client.ts:217-219`，**业务调用方没有重试循环**，只靠前端文案提示「重试」。
- 配额：keyless 默认 50 次/日（`quota.ts:12`），并发条件自增防超发（`:53-73`），`refundQuota` 按消耗当日退还（`:79-87`）；BYOK 不限额。
- 退还覆盖：起草路径一次占用只退一次（`handlers.ts:289-337`）；消融差异分析失败/编造数字退还（`ablation.ts:313-327`）；**复盘路由缺失退还**（`retrospective/route.ts:45-56`）。
- Token 使用：`chat()` 返回 `usage`，但当前未持久化到数据库；成本控制主要靠次数配额，不是实际 token 计费。
- 模型切换：设置页可切 BYOK；清空 Key 回 keyless；DB 失败回落 env 配置。

---

## 五、数据与数据库

### 5.1 数据库类型与表结构

实际库为 PostgreSQL。本地由 `embedded-postgres` 管理，生产预期为 Neon Serverless。实测 `information_schema` 共 **24 张表**（不是 22 张）。

`db/schema.sql` 使用 `CREATE TABLE IF NOT EXISTS` 建表，`scripts/migrate.mjs:28-34` 执行该文件并提供 `--reset`（DROP 全表）。唯一 `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` 是 P5 给 `ablation_experiments` 补 `applied_variant`。没有迁移版本表。

| 分组 | 表 | 用途与关联 |
|---|---|---|
| 核心旧表（8） | `users`、`projects`、`chapters`、`interviews`、`audits`、`rules`、`project_rules`、`rule_judgments` | 作者、稿子、章节、旧访谈、审校历史、规则定义、按书启停、人工判定；以 `owner_id`/`project_id` 逻辑关联 |
| 工作台与协作（10） | `messages`、`agent_tasks`、`idea_cards`、`knowledge_sources`、`style_profiles`、`works`、`work_metrics`、`growth_experiments`、`llm_quotas`、`project_revisions` | 群聊消息、任务痕迹、素材卡、知识源、DNA 画像、作品/指标/增长实验、配额、驾驶等级版本 |
| 凭证与 P5（6） | `llm_settings`、`rule_meta`、`ablation_experiments`、`ablation_versions`、`ablation_evaluations`、`rule_preferences` | 加密 BYOK 配置；规则场景/预期/副作用/优先级；消融实验、版本、四维评价、作者偏好 |

没有数据库级外键约束，关联靠字段与索引；仓储层承担归属校验。`schema.ts:21-491` 是 Drizzle 类型真源，`db/schema.sql` 与它逐列对应。

### 5.2 数据增删改写是否打通

- 已打通：项目/章节/规则/判定/消息/素材/知识源/作品/指标/实验/消融实验的 CRUD 均有仓储函数与页面或 API 调用；回归脚本真读写并验证归属。
- CAS：驾驶等级 `setDriveLevel` 在 UPDATE 内 `version+1` 且按 expectedVersion 更新；消融 apply/restore 用 `expectedBody/expectedClaim` CAS 并同事务留快照。
- 待验证/风险：部分旧仓储函数只接 `projectId`（`lib/repo/writing.ts:112 getChapters`、`:175 addChapter`、`:231 listInterviews`、`:263 listAudits`、`:288 bookStats`），当前调用方都先用 `getProject`/`getBookForExport` 做了 owner 校验，属于「调用链保证」而非「数据层保证」；未来新增调用点容易漏。

### 5.3 硬编码/测试数据

- 规则库种子是刻意硬编码：`lib/standard/default-rules.ts` 8 条核心规则、`lib/standard/book-rules.ts` 57 条书中规则；这些是产品内容资产，不是假数据。
- 本机数据库实测行数：`users=6`、`projects=7`、`chapters=2`、`idea_cards=7`、`interviews=4`、`audits=1`、`rules=1149`、`project_rules=156`，其余多数表为 0。未逐行读取内容，**不能判断这些是真实用户数据还是开发测试数据**。
- 生产代码无硬编码密钥；`.env.example` 只列键名与占位。
- 注意：代码中 `LLM_KEYLESS_ENDPOINT`/`LLM_KEYLESS_TOKEN` 未在 `.env.example` 声明（`client.ts:80-81` vs `.env.example:1-21`），尽管标准自检判定「环境变量已声明」通过；首次部署者容易漏配。

### 5.4 备份、恢复与迁移

- 有幂等建表脚本，无版本化迁移表；`db:reset` 会 DROP 全部表，只适合本地。
- 未发现数据库备份/恢复脚本。公网部署、备份策略、恢复演练均未实现/未验证。

### 5.5 用户隔离与权限

- 所有 API Route 与主要 Server Action 都先 `requireOwnerId()`；`/api/chat` 因不在 middleware 保护前缀，特别在路由内校验（`route.ts:32`）。
- 核心仓储按 ownerId+projectId 双过滤；知识源凭证按 owner 解密，响应安全视图不含密文。
- 开发态允许无签名 Cookie（`token.ts:34-59`），生产缺 `SESSION_SECRET` 拒签拒验，`check:token` 已验证。
- 未发现可复现的跨用户越权；但无数据库级外键/RLS，隔离依赖应用层一致性。

---

## 六、UI/UX 与交互实现

### 6.1 页面与导航

- 共 20 个页面路由：静态首页/关于/标准/设置/新项目/项目列表，动态项目页含工作台、概览、立项、章纲、访谈、规则、审校、导出、知识库、DNA、增长、消融、章节编辑。
- 顶栏与页脚在 `components/layout/Header.tsx`、`Footer.tsx`；工作台左栏 rail 提供项目内导航（`WorkbenchShell.tsx:38-76`）。
- 开题流程已简化为只填工作名，创建后进工作台；完整立项表单保留在 `/setup`，工作台顶部提示「地基还缺 N 项……不急着现在填」。

### 6.2 数据联动

- 概览、章纲、审校、导出共用 `getBookForExport(ownerId, id)`；规则保存会 revalidate 审计/导出/概览（`actions.ts:197-208`）。
- 工作台消息与素材在客户端镜像，权威数据仍在数据库；刷新后重读。
- 增长中心走独立 `/api/works` 作品档案，与群聊素材没有自动打通；复盘结论通过 `addIdeaCard` 反向沉淀后才进入素材池。

### 6.3 响应式、主题与状态

- `app/globals.css` 有 640/720/900/980/1180/560 等多组断点；`app/layout.tsx:48-49` 禁双指缩放。
- 双主题令牌集中在 `globals.css:11-76`，`PreferencesPanel` 写 `data-theme`，首屏脚本防闪烁（`layout.tsx:62`）。
- 加载态：`sending/busy` 在 `ChatComposer`、`DnaPanel`、`AblationList` 等；空态有 `studio/page.tsx:50-55`、概览/审校/规则页；错误态多为文字 notice。
- 问题：多处 Server Action 失败静默返回（如 `actions.ts:86,98,190-194`）；`DnaPanel.tsx` 错误提示用绿色显示。

### 6.4 明显影响体验的问题

1. **工作台章节导航错链**：所有章节项都指向 `/outline`（`WorkbenchShell.tsx:49-55`），而不是 `/chapter/[chapterId]`；概览页链接正确。用户从主入口进不去具体章节。
2. **缺失项目返回空白**：`app/studio/[id]/page.tsx:17-18` 在 `getBookForExport` 为 null 时 `return null`，没有 404 或说明。
3. **重复功能入口**：`addChapterAction`/`addChapterFormAction`（`actions.ts:92-114`）、`runAuditAction`/`runAuditFormAction`（`:174-194`）两套语义重叠。
4. **旧文案残留**：公开首页仍写「不代写」「NO GHOSTWRITING」「不代写一个字」（`app/page.tsx:81,92,107,221`）；`public/manifest.webmanifest:4` 描述仍是「不代写的写作教练」；标准页链接「为什么不代写」（`app/standards/page.tsx:202`）；导出 Markdown 仍写「未代写任何一句」（`app/api/export/[id]/route.ts:80`）。这与当前 AI 原生定位和「核心规则作者签字」并存的叙事直接冲突。
5. **移动导航缺口**：`globals.css:249-251` 在小屏隐藏三级导航，未见汉堡菜单替代。
6. **PWA 配置不一致**：`public/manifest.webmanifest:10-11` 主题色与 `layout.tsx:51-54` 的双 themeColor 不一致；线上主屏安装未实测。
7. **Service Worker**：dev 正确不注册（`ServiceWorkerRegistrar.tsx:13`）；生产缓存 `wengao-v2`，导航与 `/_next/` network-first，品牌资产 cache-first，API/RSC 走网络（`public/sw.js:16-47`）。离线导航失败会回落 `/`，可能掩盖真实错误。

以上结论基于源码与 HTTP 200 巡检；未做真机逐按钮点击验证，因此「无响应按钮」只能说静态检查未发现，不能断言完全不存在。

---

## 七、代码质量与工程质量

### 7.1 目录结构与模块划分

- `app/` 20 个页面 + 11 个 API Route；`components/features/` 29 个组件，`components/layout/` 2 个，`components/ui/` 2 个；`lib/agent/` 10 个文件，`lib/repo/` 6 个，`lib/standard/` 6 个，`lib/llm/`、`lib/auth/`、`lib/crypto/` 各自分层。
- 分层清晰：页面不直接写 SQL，统一经 `lib/repo/*`；Agent 逻辑不直接操作 HTTP；LLM 客户端独立且 `server-only`。
- 可复用基建：`--inst-*` 语义令牌、`WorkbenchShell`、`SOURCE_DISCIPLINE`、`filterDrafts`、`checkChapter`/`auditBook`、`createAgentTask`/`finishAgentTask`、各仓储的 owner 校验。

### 7.2 超大文件、重复与耦合

实测行数前几位：`app/globals.css` 1824、`docs/02` 1265、`scripts/check_standards.py` 860、`lib/standard/book-rules.ts` 648、`lib/db/schema.ts` 515、`lib/repo/ablation.ts` 497、`app/studio/[id]/rules/page.tsx` 409、`lib/coach/engine.ts` 384、`components/features/ChapterEditor.tsx` 379、`lib/repo/conversation.ts` 379、`lib/agent/handlers.ts` 374、`app/studio/actions.ts` 322。
`npm run check` 唯一 WARN 是组件体积：`ProjectForm.tsx`（232 行）和 `ChapterEditor.tsx`（379 行），已登记 DEBT-001。`app/studio/actions.ts` 聚合 16 个 Server Action，职责偏重；存在成对重复 action（加章、审校）。

### 7.3 类型安全与校验

- `tsconfig.json` 开启 `strict`、`exactOptionalPropertyTypes`、`noUncheckedIndexedAccess`、`noUnusedLocals/Parameters`；自检禁止 `any` 与 `@ts-ignore`，均通过。
- API 入参普遍用 Zod；Server Action 用 `projectDraftSchema`、`chapterPatchSchema`、`customRuleSchema`、`ruleMetaSchema` 等；DB 写入前再校验归属。
- 构建仅有 3 条既有 ESLint warning：`lib/agent/handlers.ts:312`、`lib/coach/engine.ts:151`、`lib/coach/questions.ts:28` 的 `import()` 类型注解风格。

### 7.4 异常、日志与安全

- SSE 断连吞 enqueue/close 异常（`app/api/chat/route.ts:48-59,119-123`）；LLM 失败分类清晰；知识源撤销清凭证；BYOK 换地址留空 Key 被拒。
- 安全项：无客户端密钥、密钥不进日志、`SESSION_SECRET` 派生 AES 密钥、CSP/安全响应头、ownerId 双过滤、2MB/NUL 上传防护、核心签字不可由 AI 翻案。
- 缺口：部分 Server Action 静默失败；无结构化日志；复盘配额不退还；`.env.example` 漏声明 LLM 变量；CSP 长期依赖 `unsafe-inline`；无数据库级外键/RLS。

### 7.5 性能

- 知识检索是本地分词计数，规模小时可用；无向量索引。
- `/api/works` 对每个作品再查指标与实验数（`route.ts:37-43`），属于小规模 N+1，作品多时可能放大请求。
- `rules` 表实测 1149 行、`project_rules` 156 行；规则页一次读取并分组渲染，未见分页/虚拟化。
- Service Worker 对导航与 `/_next/` 网络优先，避免旧 chunk 错配；品牌资源才 cache-first。

### 7.6 测试体系

- 无 `*.test.*` / `*.spec.*` 单元或组件测试文件。
- 有 10 个本地 check 脚本与 5 个 live 脚本，且多数为真实数据库/仓储/编排调用，不是纯源码正则；但 `check:*` 不是标准测试框架，缺少覆盖率统计。
- CI 仅跑 `npm ci`、`tsc --noEmit`、`npm run lint --if-present`、静态标准检查（`.github/workflows/standards.yml:30-40`）；**不跑 `build`、不跑任何业务 check/live 回归、不启数据库**。
- 构建在本机需要 `NODE_OPTIONS=` 绕过沙箱 shim（README:98-99、DEBT-004），普通机器不需要。

---

## 八、测试与验证结果

以下均为本次审查实际执行，且未修改业务代码。测试脚本创建临时数据后均已清理；数据库关键表行数回到测试前基线。

| 测试项 | 结果 | 证据/说明 |
|---|---|---|
| `npm run typecheck` | 通过 | `tsc --noEmit` 零错误 |
| `npm run check` | 通过 | 43 PASS / 0 FAIL / 1 WARN；唯一 WARN 为 DEBT-001 组件体积 |
| `npm run build` | 通过 | Next 15.5.29 生产构建成功，11 个静态页生成；3 条既有 ESLint warning |
| `npm run check:guest` | 通过 | 2 项：新访客 Cookie 下发；开题页只有 `title` 一个可见字段 |
| `npm run check:token` | 通过 | 生产缺密钥拒签拒验，正常签验有效 |
| `npm run check:rules` | 通过 | 9 组：8 核心 + 57 书中种子、启停、人工证据、归属、零规则 |
| `npm run check:workbench` | 通过 | 9 组：新表、旧数据可读、CAS、驾驶等级、凭证加密、Q9 签字、来源纪律 |
| `npm run check:llm` | 通过 | 5 组：配置解析、端点归一、空正文/reasoning、错误分类、配额；fetch 为注入假响应，不打真网 |
| `npm run check:pipeline` | 通过 | 11 组：意图、trace、降级、取消状态、等级门禁 |
| `npm run check:research` | 通过 | 9 组：分词、反证、撤销、来源标签、编排透传 |
| `npm run check:growth` | 通过 | 12 组：DNA、数字白名单、指标来源、实验、越权 |
| `npm run check:polish` | 通过 | 6 组：双主题、字号、神经语音、文件导入、SW 断言、配额退还 |
| `npm run check:ablation` | 通过 | 14 组：A 快照、CAS、trace、四维、多变量、偏好、ruleMeta、回滚 |
| `npm run check:pipeline:live` | 通过 | 3 项：真实签名会话工作台、SSE 消息链、落库角色链 |
| `npm run check:research:live` | 通过 | 7 项：知识库页、凭证不外泄、检索命中落卡、撤销 |
| `npm run check:growth:live` | 通过 | 7 项：DNA/增长页、建档、补录、降级复盘、实验、越权 |
| `npm run check:polish:live` | 通过 | 4 项：设置页、BYOK 加密、CSV 导入、跨作品实验拒绝 |
| `npm run check:ablation:live` | 通过 | 13 项：跨书章 404、实验页、快照、CAS、四维、偏好、导出、complete 语义、多变量 |
| 核心页面 HTTP 巡检 | 通过 | 20/20 路由返回 200（含全部动态项目页与导出 API） |
| 数据读写测试 | 通过 | 上述 check/live 真读写本地 Postgres；测试后行数回到基线 |
| AI 调用测试 | 部分通过 | 注入 fetch 的调用链测试全过；**真实外部模型调用未测试**（本环境 keyless 未配置、BYOK 表为空） |
| CI 工作流执行 | 未测试 | 仅审阅 `.github/workflows/standards.yml`；未触发 GitHub Actions |
| 公网部署/线上抽验 | 未测试 | 无公网地址；REQ-002 待回复 |
| 真机/浏览器逐按钮点击 | 未测试 | 本次仅 HTTP 巡检与脚本断言，未做人工真机走查 |

---

## 九、已知问题与技术债务

### P0（严重：安全、数据完整性或核心功能）

- **未发现已确认的 P0 缺陷。** 生产会话签名、owner 隔离、核心签字、CAS 与草稿闸门均有代码和回归证据。公网未部署是交付阻塞，但不是已发生的数据安全漏洞。

### P1（重要：影响主要业务流程）

1. **公网部署缺失**
   - 现象：无公网地址、无 Neon 连接串与域名、无部署脚本/远端。
   - 影响：真实用户无法使用；PWA 线上安装与品牌验收无法做。
   - 位置：`LEDGER.md:141` REQ-002、`README.md:73`、`package.json` scripts。
   - 方向：先提供 Neon 与域名，再接入托管部署与备份，最后做线上抽验。

2. **AI 外部调用未在本环境验证，当前所有 AI 生成走降级**
   - 现象：`LLM_KEYLESS_ENDPOINT/TOKEN` 未配置、`llm_settings` 无记录；群聊起草、消融差异、复盘均降级。
   - 影响：用户实际拿到的是人工草稿模式提示，不是 AI 正文；AI 能力真实性无法对外背书。
   - 位置：`lib/llm/client.ts:62-91`、`app/api/chat/route.ts:42-43`。
   - 方向：部署前配置 keyless 或做真实 BYOK 冒烟，记录真实模型名与响应格式。

3. **复盘路由扣额后失败/编造数字不退款**
   - 现象：`consumeQuota` 后 `generateRetrospective` 可能降级或返回编造数字，但路由不调 `refundQuota`。
   - 影响：keyless 用户额度被多扣；成本统计不准。
   - 位置：`app/api/works/[workId]/retrospective/route.ts:45-56`、`lib/agent/retrospective.ts:109-127`。
   - 方向：按 result.degraded/reason 判断并一次退还，补断言。

4. **旧定位文案多处残留**
   - 现象：首页仍写「不代写」「NO GHOSTWRITING」「不代写一个字」；manifest 描述仍是「不代写的写作教练」；标准页仍有「为什么不代写」入口；导出 Markdown 末行写「未代写任何一句」。
   - 影响：与 AI 原生定位、Agent 起草和消融实验应用后回写正文的事实冲突，严重误导外部读者；P4 声称「全文去不代写」与代码现状不符。
   - 位置：`app/page.tsx:81,92,107,221`、`public/manifest.webmanifest:4`、`app/standards/page.tsx:202`、`app/api/export/[id]/route.ts:80`。
   - 方向：全站按当前定位重写这些文案，保留「无依据不落库 / 不给总分 / 核心规则作者签字」三条真实纪律即可。

5. **工作台章节导航错链**
   - 现象：每个章节项都跳 `/outline`。
   - 影响：主入口无法进入章节编辑，核心写作路径受损。
   - 位置：`components/features/WorkbenchShell.tsx:49-55`（对照 `app/studio/[id]/page.tsx:121-124`）。
   - 方向：改成 `/studio/${projectId}/chapter/${chapter.id}`。

6. **Agent 协作深度不足**
   - 现象：一轮只路由一个角色，无 Agent 间消息/结果互传；聊天历史不进起草 prompt。
   - 影响：与「六 Agent 协作」的产品叙事有差距，上下文有限。
   - 位置：`roles.ts:49-104`、`orchestrator.ts:113-167`、`handlers.ts:307-320`。
   - 方向：明确产品口径；若继续强化，增加角色间结构化交接与上下文窗口。

7. **CI 未覆盖构建与业务回归**
   - 现象：CI 只做类型/lint/静态标准，不跑 build、10 个 check、5 个 live。
   - 影响：合并后可能破坏真实业务链路而 CI 全绿。
   - 位置：`.github/workflows/standards.yml:30-40`。
   - 方向：在 CI 加 Postgres service + migrate + 本地 check；live 可作为可选 job。

### P2（一般：体验或维护）

1. 无账号/跨设备同步（REQ-001 待回复，`LEDGER.md:140`）。
2. 知识检索是关键词命中，不是向量/RAG；API 源不实时拉取（`lib/agent/research.ts`）。
3. 无重试循环，`isRetryable` 只有定义（`lib/llm/client.ts:217-219`）。
4. `.env.example` 未声明 `LLM_KEYLESS_ENDPOINT/TOKEN`。
5. 旧仓储函数仅按 `projectId` 查询，靠调用方先校验 owner（`lib/repo/writing.ts:112,175,231,263,288`）。
6. 无备份/恢复脚本；`db:reset` DROP 全表（`scripts/migrate.mjs:28-32`）。
7. `README.md:5` 仍写 P0–P4，未同步 P5/TASK-020；README 仍称旧六阶段页面可从工作台进入，与实际左栏不符。
8. 组件体积 WARN（DEBT-001）；`app/studio/actions.ts` 聚合过多动作。
9. 无单元测试/组件测试/CI 覆盖率统计。
10. 小屏隐藏三级导航且无汉堡替代（`app/globals.css:249-251`）。
11. Service Worker 离线回落 `/` 可能掩盖错误（`public/sw.js:20`）。

### P3（优化建议）

1. CSP 从 `unsafe-inline` 升级为 nonce（next.config.ts 注释已建议）。
2. `manifest.webmanifest` 主题色与 layout 双 themeColor 对齐。
3. `DnaPanel.tsx` 错误提示颜色改为错误语义，不用绿色。
4. 合并或明确区分成对 Server Action（加章、审校）。
5. 修复 3 条 `import()` 类型注解 ESLint warning。
6. DEBT-011：`zoom: var(--font-scale)` 改根字号/em 体系并做窄屏回归。
7. `/api/works` 列表计数改为批量查询，避免 N+1。
8. 对 1149 行规则库加分页/搜索，降低规则页渲染负担。

---

## 十、总体开发成熟度评估

| 维度 | 评分（1–5） | 评分依据 |
|---|---|---|
| 产品功能完整度 | 4 | P0–P5 主线模块均交付且可运行；缺账号、公网部署、V2/V3 |
| 核心流程可用性 | 4 | 开题/群聊/章节/规则/审校/导出/知识/增长/消融主路径均有真实代码与回归；工作台章节错链、AI 当前降级 |
| AI 能力真实性与质量 | 3 | 真实 fetch 调用代码与严格闸门存在；本环境无真实模型调用，无 Agent 间协作，无重试 |
| 数据架构 | 4 | 24 表、owner 双过滤、CAS、加密凭证；无 FK/RLS、无版本化迁移与备份 |
| UI/UX 质量 | 3 | 视觉令牌统一、双主题与三栏工作台成型；错链、空状态返回 null、移动导航缺口、旧文案 |
| 代码质量 | 4 | 严格 TS、Zod、分层清晰、禁 any/ts-ignore；超大文件、重复 action、聚合 action |
| 安全性 | 4 | 生产签名强校验、密钥服务端加密、响应安全视图、上传防护；开发态裸编号、CSP unsafe-inline |
| 测试覆盖率 | 3 | 15 个回归脚本覆盖真实链路；无单元测试，CI 不跑 build/业务回归 |
| 可维护性 | 4 | 文档、台账、契约、模块边界较完整；README 状态滞后，债务已知但部分未清偿 |
| 商业化准备程度 | 2 | 无公网部署、无账号体系、无真实 AI 配置验证、无备份与线上验收 |

### 10.1 当前真实完成度

- **代码功能完成度约 80%**：L3 五个阶段与 P5 V1 都有可运行实现，本地全链路回归通过。
- **可对外服务完成度约 60%**：公网部署、账号、AI 服务配置、CI 业务门禁、线上备份/验收仍未完成。
- 因此它已经是一个**可本地演示与内测的工作台原型/半成品产品**，但还不是可直接开放真实用户的线上服务。

### 10.2 最值得肯定的部分

1. **不伪造 AI 的纪律被代码化**：未配置即降级、空正文拒绝、reasoning 不混正文、降级 trace 为空、`filterDrafts` 二次闸门。
2. **数据完整性设计扎实**：ownerId 双过滤、版本 CAS、消融 apply/restore 同事务快照与 `applied_variant` 落位。
3. **规则引擎可审计**：8 核心规则机械门禁 + 57 书中规则人工证据 + 自定义规则，按书启停，核心签字不可被 AI 翻案。
4. **回归脚本是真的**：多数脚本直连数据库、仓储与编排，不是简单源码正则；本轮 15 个脚本全过。

### 10.3 最需要优先解决的 5 个问题

1. 公网部署与 Neon/域名（REQ-002），并补备份与恢复预案。
2. 配置并验证真实 LLM 通道；修复复盘扣额不退还；补重试或明确不重试的口径。
3. 修复工作台章节错链，并清掉首页/manifest/标准页/导出文件中的旧「不代写」文案。
4. 明确并实现 Agent 协作口径（至少补结构化上下文与角色交接），避免产品叙事超过实现。
5. CI 纳入 build + 本地业务回归 + 迁移，避免静态门禁全绿但业务已坏。

### 10.4 下一阶段建议开发顺序

1. **先修 P1**：部署前置、复盘退款、章节链接、旧定位文案、CI 门禁。
2. **再做真实 AI 冒烟**：接入 keyless 或 BYOK，验证起草、消融差异、复盘的真实响应与 token 用量。
3. **然后开受邀内测**：小范围真实作者使用，重点观察开题→群聊→章节→审校→导出链路。
4. **再补 V2/V3**：自动发现实验机会、组合实验、Playbook 与发布数据驱动。
5. **最后考虑账号与跨设备同步**：依据 REQ-001 的运营决策再投入。

### 10.5 当前是否适合投入真实用户测试

- **本地/内网受邀内测：可以。** 主流程已通、数据隔离有回归、失败会如实降级，适合少量可控用户验证产品价值。
- **公网开放真实用户：不建议。** 在 REQ-002 部署阻塞、AI 通道未验证、复盘扣额缺陷、章节错链和 CI 缺口解决前，开放公网会造成体验受损与成本/数据风险。

---

## 附：本次审查的边界与未验证项

- 未读取或输出 `.env.local` 中任何密钥值，只检查了关键变量是否存在。
- 未逐行检查数据库中已有用户内容，只统计表数量与行数；不能判断存量数据是测试还是真实用户数据。
- 未触发 GitHub Actions、未部署公网、未做真机浏览器点击与 PWA 主屏安装验收。
- 未做真实外部 LLM 请求；所有 AI 相关结论区分了「代码具备能力」与「本环境已验证能力」。
- 未修改业务代码、数据库结构或线上数据；端到端测试产生的临时数据已清理并核验行数回到基线。
