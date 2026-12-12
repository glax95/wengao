# P12.0 现状复核与领域模型审查（问稿）

> 阶段：P12.0。**严格只读复核，不编码、不改库、不迁移。**
> 需求真源：`/Users/gaoxing/Downloads/wengao-p12-topic-discovery-and-guidance-requirements.md`（下称「P12 需求」）。
> 复核基线：`HEAD 3bb5fd1`（P11 完成 + 分类目录可见性修复），工作树干净。
> 复核方式：`oil-explore` thorough 档，三路并行只读探索（P11 核心数据模型 / P10 知识与 Agent 链 / 规则库与前端入口）+ 主 Agent 定向补探。所有结论附 `file:line`。

---

## 1. 现有相关实体、表、Repository、API、页面与 Agent 清单

### 1.1 实体与表（代码已确认）

| 实体 | 表 / 定义处 | 关键事实 |
|---|---|---|
| Project | `db/schema.sql:11` projects | `owner_id`+`id`；chapter idx 唯一约束在 `:40`；无「选题」相关列 |
| Chapter | `db/schema.sql:28` chapters | `project_id` 逻辑外键；`db/schema.sql:38` 版本 CAS |
| Work | `db/schema.sql:241` works | 无唯一键；历史增长/作品对象 |
| WritingOutput（P11 写作任务） | `db/migrations/0014_p11_core.sql:4-33` writing_outputs | `owner_id/project_id/content_form/primary_purpose/secondary_purpose/channel_family/audience/task_constraints/workflow_status/latest_resolved_profile_id`；**无 `topic_id`、无 title 之外的选题字段**（0015–0017 亦未补） |
| OutputBlock | `0014:39-62` | 唯一 `(output_id, content_version, ordinal)` `:60`；`resolved_profile_snapshot_id` 回指生成时快照 |
| WritingTaskProfile | `0014:64-77` | 唯一 `(output_id, version)` `:74` |
| ResolvedProfileSnapshot | `0014:79-98` | 只 INSERT，触发器 `:101-110` 拒 UPDATE |
| ChannelProfile | `0014:112-131` | owner 可空 + partial unique `:129-130` |
| RuleApplicability | `db/migrations/0015_p11_rules_tools.sql:5-22` | `form/purpose/channel/stage_scope`、`strength`、`source_type`、`can_disable`、`version/content_hash` |
| ToolDefinitions / ToolSelections / WorkflowDefinitions | `0015` | P11 工具注册与按 Profile 选用 |
| IdeaRelation / RelationEndpoints / ConfirmationEvents | `0016_p11_knowledge_closure.sql` | 关系端点可指向 idea/knowledge/chunk/message/block |
| Evaluation / BlindReview / Ablation | `0017_p11_evaluation.sql` | 四层评价与多维消融 |

**所有 P11 表均无数据库级 `REFERENCES`，是逻辑外键 + 仓储层归属校验；无 RLS。**

### 1.2 Repository / API / 页面 / Agent（代码已确认）

- 输出创建链：`app/api/writing-outputs/route.ts:36,47` → `createWritingOutput()`（`lib/repo/writing-outputs.ts:175`）；入参 `CreateWritingOutputInput` 在 `:102-107` = `{projectId,title,profile,workflowStatus?}`。**P12.4 应复用此函数，不新建任务系统。**
- 输出读写：`lib/repo/writing-outputs.ts`、`output-blocks.ts`、`profile-snapshots.ts`、`channel-profiles.ts`；owner 过滤见 `writing-outputs.ts:45-70,82,88-101`、`output-blocks.ts:164-188`。
- 个人知识检索：`searchPersonalKnowledge(ownerId, queryOptions)`（`lib/repo/personal-knowledge.ts:108`），HTTP `GET /api/knowledge/personal`（`app/api/knowledge/personal/route.ts:24,35`）。返回 `id/sourceRef/projectId/version/sourceTime/score`（`:49-75`），**不含内容哈希**；BM25 在 `lib/agent/bm25.ts:34` + `personal-knowledge.ts:282`。
- 思想卡 / 知识源 / 知识块：`ideaCards`（`asset-extraction.ts:214`、检索 `:130-146`）；`knowledgeSources`（`personal-knowledge.ts:7`）；`knowledgeChunks`（`relation-endpoints.ts:85`）。
- 关系：`addIdeaRelation()`（`idea-relations.ts:78`，AI 一律 `pending` `:86-87`）、`listIdeaRelations()` `:177`、`listRelationViews()` `:209`；端点 `upsertRelationEndpoints()`（`relation-endpoints.ts:162`）、`findRelationIdsByTargets()` `:215`；确认 `confirmation-events.ts:128`。
- 反向沉淀：`saveExtractionCandidates()`（`asset-extraction.ts:104`）全 `pending` `:133`；`decideExtractionCandidate()` `:181` 事务内仅 pending 可处置 `:192-204`，AI 文本加前缀 `:118`。
- Agent 编排：`runTurn()`（`lib/agent/orchestrator.ts:124`），分发 switch `:464-469`；Handler `handleCapture/Outline/Review/Research/Draft/Resume`（`handlers.ts:154,236,351,449,614,750`）。**未发现名为 Tool Registry 的模块**；P11 的 Tool Registry 实为 `lib/p11/tool-registry.ts`（规则/工具按 Profile 选择），与 Agent handler 分发是两层。
-统一模型调用：`invokeModel()`（`lib/llm/invoke.ts:91`），占额→重试→逐次审计→失败退还；handlers 复用见 `handlers.ts:329,665`。配额 `quotaStatus()/consumeQuota()`（`lib/llm/quota.ts:45,72`），审计 `recordLlmCall()`（`agent-context.ts:191`）。
- 不可信资料隔离：`untrustedSystemRule()`（`lib/agent/untrusted.ts:23`）、`wrapUntrustedData()` `:35`，接入 handlers `:475,477,576`。
- 资产包：`lib/asset-package/service.ts`，`ASSET_FORMAT='wengao-asset-v1'`、`ASSET_VERSION=2`（`:56-57`）；导出节 `:236-274`（含 `idea_cards` 等 32 节），导入 preflight `:334-409`、单事务 `:418+`；API `GET /api/asset-package/[id]`、`POST /api/asset-package/import`。
- 首页：`app/page.tsx` 首屏 `:85`、工作流 `:144`、硬规则 `:162`、不做 `:189`；CTA `/studio/new` 在 `:11,72,132,217`。项目列表 `app/studio/page.tsx:52-112`。
- 导航：全局 `Header.tsx:21-34`（standards/about/settings/studio）；项目内 `StageNav.tsx:30-51`（构思/结构/写作/审校/交付 + 更多工具，P12 已补「内容作品」入口）。
- 首轮状态：`project_first_runs` 表 + `lib/repo/first-run.ts:41`（pending/processing/completed/failed，CAS + 租约 `FIRST_RUN_LEASE_MS=60_000` `:16`）；`FirstRunStarter.tsx:9,17`。**这是「项目首轮对话」状态，不是全站新手引导完成度。**
- `app/about/page.tsx:33`、`app/standards/page.tsx:34` 均静态 JSX；无现成 Markdown 帮助内容系统。

## 2. 已有功能与 P12 需求的映射

| P12 需求 | 现状 | 结论 |
|---|---|---|
| G1 轻量记录想法 | 最近似入口是 `/studio/new` 立项（要填命题/读者/承诺）和 `handleCapture` 对话捕获，二者都绑定 Project | **缺口**：无脱离 Project 的一句话记录；须新增 Topic 实体 |
| G2 从个人资产发现选题 | `searchPersonalKnowledge` + BM25 + 关系 + 作品数据齐全，可检索可追溯 | **可复用**：缺的是「发现」编排与候选呈现，不是底层数据 |
| G3 规则按阶段生效 | `rule_applicabilities.stage_scope` 已支持任意字符串，但 `RULE_STAGES` 仅 `setup/interview/outline/draft/audit`（`rules.ts:10`），无 topic_* 阶段 | **小改**：扩阶段枚举 + 种子映射，不建第二套规则库 |
| G4 选题与任务解耦 | `writing_outputs` 已与 Project 解耦，可一项目多输出；但无 Topic 层 | **可衔接**：Topic→WritingOutput 新增关联即可复用全部 P11 |
| G5 使用引导 | 有 `FirstRunStarter`、静态 about/standards、StageNav | **缺口**：无全站三层帮助、无示例项目 |

## 3. 选题与 Project / Writing Task / Work 的推荐关系图

```text
owner（匿名签名会话，wg_author）
 ├── Topic（待新增，P12.1；跨项目、owner 级）
 │    ├── raw_input（原文，AI 不可覆盖）
 │    ├── source_type + source_refs → idea_cards / knowledge_sources / works / writing_outputs
 │    ├── 状态：inbox→developing→selected→in_progress→paused/archived（允许回退）
 │    └── topic_task_links（待新增）→ 1..N WritingOutput（主/辅标记）
 └── Project（既有，主题项目）
      └── WritingOutput（P11 写作任务，1..N）
           ├── WritingTaskProfile（版本化）
           ├── ResolvedProfileSnapshot（不可变）
           └── OutputBlock（按块 TRACE / 确认）
```

关键点：**Topic 不与 Project 强绑定**（灵感可先于项目存在）；WritingOutput 仍必须挂 Project（P11 既有约束，不动）。两者通过 `topic_task_links` 多对多关联，P12 第一版默认一个主 Topic、多个来源资产；`writing_outputs` 是否冗余 `primary_topic_id` 见 §7 待拍板。

## 4. 是否需要新增 Topic 表及理由

**需要新增 `topics` 表**，理由：
1. `writing_outputs` 是「有明确 Profile 的创作任务」，强制 `contentForm/primaryPurpose/channelFamily/audience` 非空（`profile.ts:40-75`），与「一句话记录、形态/目的/渠道可空」的选题语义不兼容；塞进同一张表会破坏 P11 的 CHECK 约束与非空纪律。
2. Projects 是「一本书/一个主题项目」的容器，把选题塞进 Project 会迫使每个灵感先立项，直接违反 G1。
3. 选题有独立生命周期（待整理/打磨中/入选/创作中/暂缓/归档），与 `workflow_status` 语义不同，混用会导致状态误判。
4. 需求 §2.2 明确「灵感和选题不建两套系统」——只建**一张** Topic 表即可满足（随手记录就是 inbox 状态的 Topic），不需另建灵感库。

不新增内容形态/目的/渠道分类系统：全部复用 `lib/p11/taxonomy.ts:6-16,25-69` 与 `parseWritingTaskProfile()`（`profile.ts:89`）。

## 5. 现有 P11 Profile 如何复用

- 发现/打磨阶段的 `suggestedProfiles` 只存**建议字符串**，不构造 Profile；用 `isContentForm/isWritingPurpose/isChannelFamily`（`taxonomy.ts:62-72`）校验，非法建议不落库。
- 作者点「创建写作任务」时：把已确认字段填入 `CreateWritingOutputInput.profile`，调 `createWritingOutput()`（`writing-outputs.ts:175`）；未选字段用 `defaultProfile()`（`profile.ts:101`）的默认 `long_form/share/general` 兜底，但**必须在 UI 明示是默认值而非 AI 推断**。
- 任务创建后正文/版本/评价/实验全部继承 P11，Topic 后续变化不自动改写任务；如需同步走「预览变化 + 作者确认 + `createProfileVersion()`」。

## 6. 现有规则如何映射到选题阶段

- 扩展 `RULE_STAGES`（`lib/standard/rules.ts:10`）为 7 阶段：`topic_discovery/topic_evaluation/topic_development/research/outline/drafting/review`；旧值 `setup/interview/outline/draft/audit` 保留为合法别名不删除。兼容性无需「别名映射」机制：`ruleScopeMatches()`（`rule-resolver.ts:37-63`）把空 `stage_scope` 视为全阶段适用，既有规则行（含 `stageScope: []` 的三条硬规则 `:96-107`）不迁移即继续生效；仅新增的选题规则显式写 `topic_*` 阶段。
- `rule_applicabilities.stage_scope`（`0015:11`）本身是 `text[]`，**无需改表结构**即可装新阶段；由 `ensureP11Catalog` 同款惰性种子按作者写入，不改历史 checksum。
- 规则映射（复用不复制）：`claim`（问题意识/结论先行，`default-rules.ts:11-23`）→ topic_evaluation + topic_development + outline；`evidence`（证据基础，`default-rules.ts:39-51`）→ topic_evaluation + research + review；`framework`→ topic_development + outline；`prose`→ review。**「受众价值」「具体性」在现有规则中无独立 id**（复核确认），建议以 `claim` 的 check 文本扩写，或新增 2 条作者可关的 book 规则；须拍板。
- 硬底线 `sys-source-truth/sys-author-voice/sys-core-signoff`（`rule-resolver.ts:65-70,95-109`，`strength=hard+sourceType=system+canDisable=false`）在所有选题阶段强制加载，作者偏好不可覆盖；`assertRuleDisableAllowed()` `:176-196` 复用。
- 每次 AI 选题分析保存 `appliedRuleRefs = [{ruleId,version,contentHash,stage}]`，与 `ResolvedProfileSnapshot` 同思路，写到 `topic_analysis_runs` 表。

## 7. 现有个人知识与思想关系如何被 AI 选题发现使用

- 检索：`searchPersonalKnowledge()`（`personal-knowledge.ts:108`），按 owner + 状态/时间/项目过滤后 BM25 打分（`:121-146,282`），先检索少量高相关来源，不无差别注入；结果含 `sourceRef/version/sourceTime` 可追溯。
- 新联系：`listRelationViews()`（`idea-relations.ts:209`）+ `findRelationIdsByTargets()`（`relation-endpoints.ts:215`）发现「多条思想资产形成联系」；冲突/反例从关系类型筛。
- 知识缺口：对比 `evidence` 类规则的 check 与已检索到的证据，把缺口表述成**待研究问题**，不写成事实。
- 历史作品：从 `writing_outputs` / `works`（`db/schema.sql:241`）按 owner 列出，提取可深入子话题；禁止仅改写标题包装成新选题。
- 推荐候选全部 `status='suggested'`/pending，用户保存才 INSERT topics；复用 `saveExtractionCandidates()`（`asset-extraction.ts:104`）与 `decideExtractionCandidate()` `:181` 的「AI 一律 pending + 事务内仅 pending 可处置」纪律。
- 提示词注入防护复用 `untrustedSystemRule()` + `wrapUntrustedData()`（`untrusted.ts:23,35`）。

## 8. 数据迁移、权限、删除、导出与备份影响

- **迁移**：新增 `0018_p12_topics.sql`（topics / topic_task_links / topic_analysis_runs / topic_recommendations / onboarding_state），纯追加，不改 0001–0017 checksum，不回填既有数据。不把旧 Project/Work 自动转成 Topic（P12 需求 §11.5）。
- **权限**：所有新表带 owner_id；每个 repo 函数第一参数 ownerId 并 `eq(ownerId)`（沿用 `personal-knowledge.ts:121,130` 模式）；Topic↔Task 关联校验二者同 owner。
- **删除**：Topic 删除只删自身 + 关联边 + 未保存候选，**不动 WritingOutput / idea_cards / knowledge_sources**；用事务保证。归档用 `archived_at` 软删除，可恢复。
- **导出/导入**：`lib/asset-package/service.ts:56-57` 的 `ASSET_VERSION` 从 2 升 3（格式名 `wengao-asset-v1` 保持不变，与 P11 v1→v2 同策略），新增 3 节 `topics/topic_task_links/topic_analysis_runs`；旧包缺节按空导入并写报告；导入报告逐条记录缺失引用，不静默伪造。单输出导出是否带 topic 信息见 §9 拍板点。
- **备份**：迁移前按既有纪律跑 `npm run db:backup`（`scripts/backup.mjs`），保留 `.sha256`。

## 9. 分阶段文件影响清单与回滚方案

### 分阶段文件影响清单

| 阶段 | 新增文件 | 修改文件 |
|---|---|---|
| P12.1 | `db/migrations/0018_p12_topics.sql`（首版只含 topics）、`lib/repo/topics.ts`、`lib/p12/topic-status.ts`、`app/api/topics/**`、`app/topics/**`、`components/features/Topic*`、`scripts/check-p12-topics.mjs` | `app/page.tsx`、`components/layout/Header.tsx`、`app/studio/page.tsx`、`LEDGER.md`、`package.json` |
| P12.2 | `lib/p12/topic-rubric.ts`、`lib/p12/topic-analysis.ts`、`lib/repo/topic-analysis.ts`、`app/api/topics/[id]/coach/**`、`scripts/check-p12-rubric.mjs` | `lib/standard/rules.ts`（RULE_STAGES 扩展）、`lib/p11/rule-resolver.ts`（stage 复用）、0018 追加 topic_analysis_runs 节（仍同一迁移文件，未发布前可改；已发布则 0019） |
| P12.3 | `lib/agent/topic-discovery.ts`、`app/api/topics/discover/**`、`scripts/check-p12-discovery.mjs`、`scripts/check-p12-discovery-eval.mjs` | `lib/llm/invoke.ts` 调用点、`lib/repo/topic-recommendations.ts`、0018/0019 |
| P12.4 | `lib/p12/topic-to-task.ts`、`app/api/topics/[id]/tasks/**`、`scripts/check-p12-derive.mjs` | `lib/repo/writing-outputs.ts`（复用 createWritingOutput）、`components/features/TopicDetail.tsx` |
| P12.5 | `app/help/**`、`components/features/Onboarding*`、`lib/repo/onboarding.ts`、`docs/HELP-*.md`、`scripts/check-p12-help.mjs` | `app/layout.tsx`、`app/page.tsx`、`Header.tsx`、`package.json` |
| P12.6 | `docs/P12-ITERATION-REPORT.md`、`scripts/check-p12-e2e.mjs` | `LEDGER.md`、`交接文档.md`、发布包 |

### 回滚方案

- **数据库**：0018 纯追加，`down` 顺序为 drop topic_recommendations → topic_analysis_runs → topic_task_links → topics → onboarding_state；不改/不删任何 P11 及更早表的数据或约束。迁移前 `npm run db:backup` 留 `.sha256`。
- **代码**：每阶段一个 git commit；回滚按 commit 逆序 revert，不动 P10/P11 文件（除上表列出的必要入口行）。
- **资产包**：v3 导入兼容 v1/v2（缺节按空 + 报告说明）；v3 失败不覆盖既有项目数据（沿用 `preflightAssetPackage` + 单事务）。

---

## 10. 待用户拍板的产品问题（P12.0 不自行决定）

| 编号 | 问题 | 选项 / 推荐 | 影响阶段 |
|---|---|---|---|
| DEC-01 | Topic 作用域：owner 级跨项目，还是项目内？ | 推荐 **owner 级**（灵感可先于项目，需求 §2.3 倾向；且 P10 偏好/关系已是 owner 级） | P12.1 全链 |
| DEC-02 | `writing_outputs` 是否加 `primary_topic_id`？ | 推荐 **加可空列**（只记主选题，方便列表展示；辅关联走 topic_task_links），或完全靠关联表 | P12.1 迁移、P12.4 |
| DEC-03 | Topic 删除口径 | 推荐 **软删除（archived_at）+ 可恢复**，硬删除只删未派生任务的 Topic；不误删作品 | P12.1 删除逻辑 |
| DEC-04 | AI 选题发现走哪条链 | 推荐 **复用 `runTurn` + 新 handler + `invokeModel`**（统一配额/审计/CAS），而非另起直连模型脚本 | P12.3 |
| DEC-05 | 规则缺口「受众价值 / 具体性」 | 推荐 **扩展 `claim` 规则 check 文本**，避免规则膨胀；或新增 2 条可关的 book 规则 | P12.2 |
| DEC-06 | 首次引导状态存哪 | 推荐 **新增 owner 级 `onboarding_state` 表**（复用 existing FirstRunStarter 的 CAS 思路但不复用其项目级状态） | P12.5 |
| DEC-07 | 示例项目形态 | 推荐 **首字母静态演示页 + 明确「演示内容」标识**，不写真实用户库，不进 AI 检索 | P12.5 |

以上七项均不阻塞 P12.1 的**纯 Topic 表与快速记录**（DEC-01/02/03 影响其迁移与删除细节，需在 P12.1 开工前确认）。
