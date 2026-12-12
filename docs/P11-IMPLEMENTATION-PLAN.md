# P11 写作任务配置系统与多形态创作实施方案（问稿）

> 阶段：P11.0 规格定稿候选，**仅复核与规划，未改代码、未改数据库**。
> 基线：`main@51e8d24`；审查包 `wengao-source-2026-12-12-P10-review.zip`。
> 需求真源：`requirements/wengao-p11-writing-profile-and-multiform-requirements.md`。
> 配套文档：`P11-DOMAIN-MODEL.md`、`P11-PROFILE-CATALOG.md`。
> 闸门：**P11.0 未通过用户验收，不开始 P11.1 的 Schema 变更。**

---

## 1. P11.0 只读复核结论

三路并行只读探索覆盖：P10 四项生产调用链、数据模型/迁移/资产包、规则/Agent/实验链路。结论是 P10 的底层代码存在，但四项能力都没有形成完整产品闭环；只有两处进入生产边界：`handleDraft` 读取偏好注入（`lib/agent/handlers.ts:543-546`）和跨项目个人知识只读 API（`app/api/knowledge/personal/route.ts:35`）。

| 能力 | 生产入口现状 | 代码证据 |
|---|---|---|
| 思想关系 CRUD | 仅 Repository 与 P10 回归脚本；app/components 无入口 | `lib/repo/idea-relations.ts:41,63,81,106,126,151`；`scripts/check-p10-relations.mjs:58,80,125` |
| 文章反向沉淀 | 纯函数 + Repository + 脚本；无 API/UI | `lib/knowledge/extract.ts:76`、`lib/repo/asset-extraction.ts:33,61,86` |
| 作者偏好 | 写入/关闭/反馈仅脚本；生产只读偏好注入 | `lib/repo/style-preferences.ts:37,70,88`、`handlers.ts:543-546` |
| 个人知识 | owner 只读 API + 脚本；未进 WritingContext / DraftTaskSpec | `lib/repo/personal-knowledge.ts:58`、`app/api/knowledge/personal/route.ts:35` |

代码事实同时确认：

- `confirmIdeaRelation()` 只检查 `confirmedRef` 非空，不验证消息/操作事件归属（`lib/repo/idea-relations.ts:63-76`）。
- `idea_relations` 两端只能指向 idea_cards，`sourced_from` 只是标签（`lib/db/schema.ts:385-392`、`lib/agent/relation-types.ts:8-16`）。
- `deleteProjectCascade()` 按关系记录 project_id 删除，跨项目边可能悬空；生产未调用 `deleteIdeaRelationsFor()`（`lib/repo/project-lifecycle.ts:59-86,130-149`）。
- `extractCandidates()` 用 `body.indexOf(quote)` 算 offset，保存时只验 `includes`，处置不在事务内条件更新（`lib/knowledge/extract.ts:80-85`、`lib/repo/asset-extraction.ts:38,89-135`）。
- 偏好范围仅全局/单项目；`style_feedback` 无生产写入（`lib/repo/style-preferences.ts:17-25`、`lib/db/schema.ts:458-474`）。
- `searchPersonalKnowledge()` 全量取四张表后 Node 内存 includes 过滤，未用 BM25（`lib/repo/personal-knowledge.ts:58-68,147-158`）。
- 资产包导出 20 节、导入只重建 11 节；P10 三张新表完全未进包（`lib/asset-package/service.ts:90-112,205-371`）。
- 规则无版本/强度，只有项目启停（`lib/standard/rules.ts:13-34`、`lib/repo/rules.ts:131-146`）；角色、上下文、检索硬编码，`DraftTaskSpec` 固定 300–600 字、TRACE 只挂整篇（`lib/agent/draft-spec.ts:11-39,67`、`handlers.ts:464-472,492,550`）。
- 消融已支持 single + multiVariable，但溯源无 Profile/完整 Prompt/promptVersion（`db/schema.sql:324-360`、`lib/agent/ablation.ts:45-54`）。

---

## 2. P10 四项闭环影响图（P11.0-A~G）

| 编号 | 外部可见变化 | 必改文件/模块 | 验收 |
|---|---|---|---|
| A 确认凭据 | 作者确认 AI 关系时，只能选真实消息/操作事件；任意字符串不能提升为事实 | 新增 `lib/repo/confirmation-events.ts`；改 `lib/repo/idea-relations.ts`、`lib/agent/relation-types.ts`；新增 `app/api/idea-relations/route.ts` | 伪造 ID / 他 owner / 他项目 / 已删消息 / 重复确认 / 竞争确认全部被拒 |
| B 关系语义与端点 | 来源关系能指向知识源、消息、输出块并保留定位；只有 supports/refutes 可直接作论证关系 | `lib/agent/relation-types.ts`、新增 `relation-endpoints.ts`、改 `lib/agent/orchestrator.ts` | 关系输出带方向、两端内容、类型、状态、凭据、来源；derives_from 不自动变证据 |
| C 跨项目生命周期 | 删项目/思想卡不残留悬空边；导出明确处理跨项目端点 | `lib/repo/project-lifecycle.ts`、`lib/repo/idea-relations.ts`、`lib/asset-package/service.ts` | 两端分属不同项目 → 删任一端 → 查询/导出/导入全链路测试 |
| D 反向沉淀入口 | 作品完成后作者可主动「提取可沉淀思想」；候选可确认/修改/拒绝并保留旧版本 | 改 `lib/knowledge/extract.ts`、`lib/repo/asset-extraction.ts`；新增作品动作与候选列表入口 | 服务端验 `slice(offset,offset+length)===quote`；SHA-256 dedupe；事务条件更新；拒绝保留原因 |
| E 偏好闭环 | 作者能查看/确认/改/启用/停用偏好；采纳/修改/拒绝自动记事件但不自动固化 | 改 `lib/repo/style-preferences.ts`、`lib/style/preferences.ts`；新增偏好 API 与页面入口 | 范围维度、具体性优先、并发 upsert、反馈不转偏好 |
| F 个人知识进上下文 | 跨项目思想资产按 BM25 + 元数据筛选进入 WritingContext；排除项不复活 | 改 `lib/repo/personal-knowledge.ts`、`lib/agent/writing-context.ts`、`lib/agent/orchestrator.ts`、`lib/agent/draft-spec.ts` | 相关资产进上下文、不相关不进、excluded 不复活、token 预算生效 |
| G 资产包与生命周期 | 新对象可迁移，v1 仍可导入，无法映射的行如实报告 | `lib/asset-package/service.ts`、`lib/repo/project-lifecycle.ts`、`scripts/p11-migrate.mjs` | v1/v2 往返；未映射关系/候选/来源出现在导入报告；无密钥外泄 |

复用基建（已核实）：`lib/agent/bm25.ts:12-37`（BM25）、`lib/auth/session.ts:18`（requireOwnerId）、`lib/repo/writing.ts:373`（assertOwnsProject）、Zod 校验 `app/api/knowledge/personal/route.ts:11-22`、`app/studio/actions.ts:435-462`（P7 确认动作模式）、`lib/asset-package/service.ts`（manifest/sha256/密钥检查）。

---

## 3. 分批改造顺序与验收

### P11.1 分类与 WritingOutput 领域模型
外部变化：同一主题项目可创建长文、口播、课程三个输出；各自 Profile、正文、版本独立，共用思想资产。
改动：分类枚举、渠道 Profile、`writing_outputs`/`output_blocks`/`writing_task_profiles`/`resolved_profile_snapshots`、旧长篇项目默认 `long_form` 适配；迁移 0014。
验收：三个输出各自创建、编辑、版本化、导出；历史 chapters 仍可原样读写；无破坏性迁移。
不做：不重做 UX-7，不新增独立 Agent，不一次性转换历史正文。

### P11.2 规则动态解析与 Tool Registry
外部变化：切换形态/目的/渠道，本次生效规则与工具真实变化，并能看到加载说明与冲突。
改动：规则元数据、Rule Resolver、Tool Registry、workflow 与 output schema 版本、快照写入；迁移 0015；保留 `DraftTaskSpec` 兼容。
验收：不适用工具不运行；硬安全规则不被偏好覆盖；规则条数来自真实解析。
不做：不把所有工具 Prompt 塞进一次调用。

### P11.3 四种形态工作流与结构化输出
外部变化：口播有时间段/画面/字幕/CTA，课程有目标/模块/课时/评价，研究有问题/方法/证据/引用；不再统一 300–600 字。
改动：输出块 persona/schema、起草按块 TRACE、作者逐块采纳；改 `draft-spec.ts`/`draft-check.ts`/`handlers.ts`。
验收：四种形态可创建、保存、编辑、版本化、导出；Schema 校验失败不落库；TRACE 到块/关键段落。
不做：不静默覆盖原稿，不把 AI 建议直接写成正文。

### P11.4 P10 闭环与多形态知识复用
外部变化：关系确认、反向沉淀、偏好管理、跨项目检索都能从产品界面走通并按形态生效。
改动：执行 §2 的 A–F；迁移 0016；DNA 按形态分组证据。
验收：项目 A 的确认观点进入项目 B 的口播/课程任务；未确认关系、排除项、推断偏好不伪装成作者事实。
不做：不以向量库/图库为前置；不自动确认 AI 抽取结果。

### P11.5 任务评价与多维消融实验
外部变化：可只改一条规则、只改目的、只改渠道做对照；评价逐项无总分；来源分离。
改动：评价配置/结果表、实验类型扩展、快照条件固定、配对生成与盲评记录；迁移 0017。
验收：三个指定实验可跑；跨形态比较必须标多因素探索；旧 A/B 实验继续可读。
不做：不抓平台数据，不编造样本量，不给综合分。

### P11.6 迁移、资产包、回归与最终验收
外部变化：项目包 v2 与 v1 兼容；新输出、快照、候选、关系往返完整；报告可审计。
改动：资产包 v2、导入报告、全量门禁、台账与报告更新。
验收：typecheck/lint/check/build + P8/P9/P10 + P11 新回归；真人评价按 DEBT-018 另行安排，脚本不代填。
不做：不部署公网、不连生产库（REQ-002/003 未解）。

---

## 4. 新增 API / Server Action / Repository / 迁移清单

### API / Server Action（挂现有路由体系，不重做 UX）
- `app/api/idea-relations/route.ts`：关系建议/确认/排除/查询；确认走 `confirmation-events`。
- `app/api/extraction/route.ts`：候选列表、作者处置（确认/修改/拒绝）。
- `app/api/style-preferences/route.ts`：偏好查看/确认/修改/启用/停用/归档。
- `app/api/writing-outputs/route.ts` 与 `app/api/writing-outputs/[id]/blocks/route.ts`：多输出与结构化块 CRUD。
- `app/api/profiles/route.ts`：任务摘要识别、作者确认、快照读取。
- `app/api/owner-profile-data/route.ts`（用户已拍板交付）：作者个人资料包导出，含全局 style_preferences 与 owner 级思想关系；默认不随项目包走。
- 扩展 `app/api/ablation/route.ts`：实验类型、快照 id、评价来源。
- UI 入口复用：`app/studio/[id]/rules/page.tsx`（规则/Profile 配置）、`components/features/StageNav.tsx`（项目内五阶段 + 更多工具，挂载于 `app/studio/[id]/layout.tsx:52`）、`components/features/WorkbenchShell.tsx:83-95`（现有侧栏入口：知识库/规则库/导出/增长中心/写作 DNA，不叫「更多工具」）、`app/studio/[id]/audit/page.tsx`、`ablation/page.tsx`、`growth/page.tsx`、`export/page.tsx`。

### Repository（新增或扩展）
- 新增：`writing-outputs.ts`、`output-blocks.ts`、`profile-snapshots.ts`、`channel-profiles.ts`、`rule-applicability.ts`、`tool-registry.ts`、`confirmation-events.ts`、`relation-endpoints.ts`、`evaluation.ts`、`owner-profile-package.ts`（可选，作者个人资料包）。
- 扩展：`idea-relations.ts`、`asset-extraction.ts`、`style-preferences.ts`、`personal-knowledge.ts`、`project-lifecycle.ts`、`asset-package/service.ts`。
- 全部读写第一参数 ownerId，写入前按现有模式做 `assertOwnsProject` / `requireOwnerId`；AI 建议默认 pending。

### 迁移
- `scripts/p11-migrate.mjs`（自包含入口，只应用 0014–0017）。
- `db/migrations/0014_p11_core.sql`、`0015_p11_rules_tools.sql`、`0016_p11_knowledge_closure.sql`、`0017_p11_evaluation.sql`。
- 字段与索引详见 `P11-DOMAIN-MODEL.md` §3–4；不改 0001–0013、不改历史 checksum。

---

## 5. 测试与回归脚本清单

| 新脚本 | 覆盖范围 | 关键断言 |
|---|---|---|
| `check:p11-classification` | 四形态/六目的/渠道族、主次目的约束 | 分类稳定、research 不泛化、convert 有 CTA 路径 |
| `check:p11-output` | 多输出、块 Schema、版本、旧项目兼容 | 同项目多输出互不影响；历史 chapters 可读；校验失败不落库 |
| `check:p11-profile` | Profile 识别确认、快照不可变 | 修改 Profile 不影响历史快照与实验条件；同输出多次生成留下多快照，块版本回指当时快照 |
| `check:p11-rules` | 规则解析、工具选择、冲突展示 | 不适用工具不运行；硬规则不可覆盖；条数真实 |
| `check:p11-forms` | 四形态工作流与输出块 | 口播时长、课程对齐、研究引用、长文连贯 |
| `check:p11-closure` | P11.0-A~F 闭环 | 凭据伪造/越权拒绝；精确 offset；并发处置；BM25 进上下文；排除项不复活 |
| `check:p11-eval` | 四层评价（用户已拍板）、无总分、来源分离、实验类型 | 不给总分；跨形态标多因素；旧实验可读 |
| `check:p11-assets` | v1/v2 资产包往返、删除与导入报告 | 逐节计数；未映射行报告；无密钥；owner 隔离 |
| `check:p11-personal-package` | 作者个人资料包导出/导入 | 全局偏好与 owner 级关系只走个人资料包；项目包默认不夹带 |
| `check:p11-live` | 真实模型任务样本 | 不注入 fetch；真实调用；trace 非空；成本/耗时如实记录；人类评分不代填 |

既有回归必须保持：P8 九套、P9 六套、P10 四套、UX-7 六套、P7/pipeline/llm；统一门禁 typecheck/lint/check/build。

---

## 6. 风险与技术债

| 编号 | 风险/债务 | 影响 | 处理窗口 |
|---|---|---|---|
| DEBT-022 | 关系归属口径双轨、跨项目边悬空 | 删除/导出后引用失效 | P11.0 定模型，P11.4 修复并回归 |
| DEBT-023 | P10 四项只有底层代码，未进用户流程 | 报告「完成」与产品可用性不一致 | P11.0 设计，P11.4 落地 |
| DEBT-024 | 资产包导出 20 节、导入 11 节；P10 三表未进包 | 跨项目复用丢数据 | P11.6 v2 + v1 兼容 |
| DEBT-025 | DraftTaskSpec 固定 300–600 字、整篇 TRACE | 四种形态被压平，来源定位粗 | P11.3 按块 Schema 与 TRACE |
| DEBT-026 | personal-knowledge 全量内存过滤 | 作者数据规模增大后延迟与内存上升 | P11.0-F 设计、P11.4 改 SQL 候选 + BM25 + 预算 |
| DEBT-027 | 并发确认/处置竞争 | 同一 AI 建议被重复确认或沉淀 | P11.0-A/D 事务条件更新与冲突测试 |
| DEBT-001 | 四个大组件超 200 行建议值 | 唯一既有 WARN，改动易冲突 | P11 新增逻辑拆模块，不顺手堆叠 |
| DEBT-017/018 | 生产 Neon 未验、真人验收未做 | 不能宣称生产可用或体验已通过 | 随 REQ-002 单独处理，脚本不代填 |

其他边界：平台规范带来源/版本/核验日期，不写算法传闻；不抓平台数据；不开放注册/多人协作/跨设备同步；所有新测试隔离，不读写真实配置或生产库。

---

## 7. 分层验证标准

- **执行器局部快测**：每个阶段改完只跑该阶段 `check:p11-*` 与 typecheck/lint；失败修到同一命令转绿，最多 3 轮；不删测试、不放宽断言。
- **合并门禁**：P11 全部完成后统一跑 typecheck、lint、`npm run check`、`NODE_OPTIONS= npm run build`、P8/P9/P10/P11 全部本地回归、UX-7 浏览器走查。真实模型与真人评价另列，不冒充通过。
- **过程不变量**：owner 隔离、AI 建议 pending、确认凭据可验证、快照不可变、TRACE 非空、无总分、无密钥外发、导入失败事务回滚。
- **构建与打包边界**：Node >=22；`NODE_OPTIONS= npm run build`；迁移只追加；资产包 v2 不导出凭证。

---

## 8. 用户拍板结果（2026-12-12，P11.1 闸门已解除）

1. **思想关系归属**：owner 级个人思想网络；`project_id` 仅记录创建场景。删除项目按端点清理，支持跨项目复用。
2. **跨项目关系与全局偏好导出**：项目包包含外部端点最小快照并在导入报告提示；全局 style_preferences 与 owner 级关系另做受控作者个人资料包，项目包默认不夹带。
3. **AI 语义抽取**：确定性初筛后同时接 AI 补充候选；AI 结果全部标 `suggested` / `pending`，必须作者逐条确认才入库，不自动确认。
4. **评价体系层数**：四层（通用质量 / 内容形态 / 写作目的 / 分发渠道），不给总分。
5. **作者个人资料包**：P11.6 一并提供受控导出与 `check:p11-personal-package` 回归。

五项均已拍板，P11.1 的 Schema 变更可以启动。
