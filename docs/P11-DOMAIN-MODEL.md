# P11 领域模型与实体关系（问稿）

> 阶段：P11.0 只读复核产物。仅描述现状与拟议模型，**未改数据库、未写业务代码**。
> 基线：`main@51e8d24`（P10 完成），审查包 `wengao-source-2026-12-12-P10-review.zip`。
> 需求真源：`requirements/wengao-p11-writing-profile-and-multiform-requirements.md` §5、§19–21、§22。
> 纪律：P11.0 未通过用户验收前，不开始 P11.1 的 Schema 变更；老项目不破坏性迁移。

---

## 1. 现状实体关系图（代码事实）

```mermaid
erDiagram
    OWNER ||--o{ PROJECT : owns
    PROJECT ||--o{ CHAPTER : has
    PROJECT ||--o{ CHAPTER_VERSION : versions
    PROJECT ||--o{ WORK : archives
    PROJECT ||--o{ IDEA_CARD : holds
    PROJECT ||--o{ IDEA_RELATION : scopes
    PROJECT ||--o{ ASSET_EXTRACTION_SUGGESTION : suggests
    PROJECT ||--o{ STYLE_FEEDBACK : records
    OWNER ||--o{ STYLE_PREFERENCE : prefers
    OWNER ||--o{ KNOWLEDGE_SOURCE : owns
    KNOWLEDGE_SOURCE ||--o{ KNOWLEDGE_CHUNK : chunks
    IDEA_CARD ||--o{ IDEA_RELATION : "from / to"
    CHAPTER ||--o{ ASSET_EXTRACTION_SUGGESTION : quotes
```

事实与依据：

| 实体 | 归属/主键/状态 | 依据 |
|---|---|---|
| `projects` | `id`；`owner_id`；status=setup/writing/auditing/done，另有 archived_at/deleted_at | `db/schema.sql:11-25`（基础列）、`db/migrations/0008_p8_lifecycle.sql:4-5` 与 `lib/db/schema.ts:52-53`（归档/删除列） |
| `chapters` | `id`；只有 `project_id`（无 owner_id）；`content_version` 默认 1；(project_id,idx) 唯一 | `db/schema.sql:28-40`（基础列）、`lib/db/schema.ts:131` 与 `db/migrations/0008_p8_lifecycle.sql:8`（content_version） |
| `chapter_versions` | `id`；`project_id+owner_id+chapter_id`；唯一(chapter_id,content_version) | `db/migrations/0008_p8_lifecycle.sql:11-30` |
| `works` | `id`；`project_id+owner_id`；仅 title/summary/retrospective，无状态列 | `db/schema.sql:241-251`、`lib/db/schema.ts:477-494` |
| `idea_cards` | `id`；`project_id+owner_id`；status=pending/confirmed/excluded | `db/schema.sql:140-154`、`db/migrations/0004_p7.sql:5-7` |
| `idea_relations` | `id`；`owner_id+project_id`；from/to 均为 UUID 且语义上只指向 idea_cards；status=pending/confirmed/excluded | `db/migrations/0013_p10.sql:5-27`、`lib/db/schema.ts:385-392` |
| `asset_extraction_suggestions` | `id`；`owner_id+project_id+chapter_id`；status=pending/confirmed/rejected/modified | `db/migrations/0013_p10.sql:30-53` |
| `style_preferences` | `id`；`owner_id`，`scope_project_id` 可空表示全局；mode=observed/preferred/suggested，enabled | `db/migrations/0013_p10.sql:56-69` |
| `style_feedback` | `id`；`owner_id+project_id`，chapter_id 可空；action=adopted/modified/rejected | `db/migrations/0013_p10.sql:72-83` |
| `knowledge_sources` / `knowledge_chunks` | owner 级来源与切片，BM25 检索的输入 | `lib/db/schema.ts:312-364` |

关键事实：

1. 数据库层几乎没有外键；只有 `project_first_runs.project_id → projects`、`messages.target_chapter_id → chapters`（`db/migrations/0005_ux7.sql:5,24`）。归属靠仓储层的 owner 校验，不靠 DB 约束。
2. `works` 是完稿档案与增长指标载体（由 `lib/repo/growth.ts:95-133` 建档并写 AI 复盘），不是交付内容本身。复用它做 `WritingOutput` 会破坏现有 works API、资产包与增长链路。
3. `deleteProjectCascade()` 按 `project_id` 逐表删 25 张项目作用表，并清作者级偏好的项目 scope（`lib/repo/project-lifecycle.ts:59-86,130-149`）；但跨项目关系边不按端点清理，生产路径也未调用 `deleteIdeaRelationsFor()`（`p10-audit`：跨项目端点悬空风险）。
4. `idea_relations.from_idea_id/to_idea_id` 不能表达知识源、消息或输出块，`sourced_from` 只是七类标签之一（`lib/agent/relation-types.ts:8-16,20-28`），没有 targetKind/sourceRef 列。
5. 资产包导出 20 节、导入只重建其中 11 节；规则绑定、rule_meta 类节、全部 ablation 节与 `writing_context_snapshots` 只导出不导入；P10 三张新表完全未进包（`lib/asset-package/service.ts:90-112,205-371`）。

---

## 2. 拟议 P11 实体关系图（P11.1+ 目标，未实施）

```mermaid
erDiagram
    PROJECT ||--o{ WRITING_OUTPUT : derives
    PROJECT ||--o{ PROJECT_RESOURCE : holds
    WRITING_OUTPUT ||--o{ OUTPUT_BLOCK : contains
    WRITING_OUTPUT ||--o| WRITING_TASK_PROFILE : configured_by
    WRITING_OUTPUT ||--o{ RESOLVED_PROFILE_SNAPSHOT : snapshots
    RESOLVED_PROFILE_SNAPSHOT ||--o{ RULE_APPLICABILITY : resolves
    RESOLVED_PROFILE_SNAPSHOT ||--o{ TOOL_SELECTION : selects
    PROJECT_RESOURCE ||--o{ IDEA_RELATION : relates
    IDEA_RELATION ||--o{ RELATION_ENDPOINT : has
    RELATION_ENDPOINT }o--|| RESOURCE_TARGET : points_to
    PROJECT_RESOURCE ||--o{ EXTRACTION_SUGGESTION : suggests
    OWNER ||--o{ STYLE_PREFERENCE : scoped
    OUTPUT_BLOCK ||--o{ STYLE_FEEDBACK : feedback
    RESOLVED_PROFILE_SNAPSHOT ||--o{ EVALUATION_RESULT : evaluated_by
    EVALUATION_RUBRIC ||--o{ EVALUATION_RESULT : defines
    ABLATION_EXPERIMENT }o--|| RESOLVED_PROFILE_SNAPSHOT : controls
```

设计原则：

- `Project` 仍是主题/思想工作空间；`WritingOutput` 是具体交付物，一个项目可有多个输出。
- 所有可复用资产以 `PROJECT_RESOURCE`（统一逻辑视图，物理仍落 idea_cards / knowledge_chunks / messages / output_blocks）为来源；不新建重复正文表。
- `ResolvedProfileSnapshot` 不可变：规则、工具、工作流、输出 Schema、评价版本、Prompt 版本、模型与生成参数在生成时一次冻结，历史作品和实验只引用快照。
- `IDEA_RELATION` 归属建议改为 **owner 级个人思想网络**，同时保留 `project_id` 作为「创建场景/来源项目」；删除项目按端点清理关系，不能只按关系记录的 project_id。
- `RELATION_ENDPOINT` 支持 `idea_card` / `knowledge_chunk` / `message` / `output_block` / `knowledge_source` 等 targetKind，并保存 sourceRef、versionId、contentHash、offset、length。
- `CONFIRMATION_EVENT` 统一确认凭据：作者消息、作者操作、导入事件都可作为可验证凭据；`confirmedRef` 只存事件 id，不存任意字符串。

---

## 3. 拟议新表字段与索引（P11.1+，尚未创建）

> 明细以最终迁移文件为准；此处锁定字段意图与约束，防止实现时发散。

### 3.1 `writing_outputs`（P11.1）
- `id` UUID PK，`owner_id` UUID NOT NULL，`project_id` UUID NOT NULL；
- `title` text，`content_form`（four enums），`primary_purpose`，`secondary_purpose` nullable；
- `channel_family`，`channel_profile_id` nullable，`channel_profile_version` nullable；
- `audience` jsonb，`task_constraints` jsonb，`workflow_status` text，`archived_at` nullable；
- `latest_resolved_profile_id` nullable（仅指向当前有效快照，便于列表展示）；输出与快照是 **一对多**，每次生成/审校/消融都新增不可变快照，历史不随当前指针改变；
- 索引：`(owner_id, project_id)`、`(owner_id, content_form)`、`(owner_id, workflow_status)`；
- 与 `works` 完全独立，历史项目通过默认 `long_form` 适配层按需映射，不回填历史 chapters。

### 3.2 `output_blocks`（P11.1/P11.3）
- `id` UUID PK，`owner_id`，`output_id`，`project_id`；
- `ordinal` int，`block_type` text（section/beat/module/lesson/activity/claim/evidence/citation 等），`title` text，
  `content` text，`plain_text` text（检索索引），`structured` jsonb；
- `content_version` int，`resolved_profile_snapshot_id` UUID nullable（该块版本生成时冻结的快照），
  `source_refs` jsonb，`created_by` text（user|ai），`confirmed_by` nullable，
  `turn_id` nullable，`content_hash` text；
- 唯一 `(output_id, content_version, ordinal)`；索引 `(owner_id, output_id, ordinal)`、`(output_id, resolved_profile_snapshot_id)`。

### 3.3 `writing_task_profiles` 与 `resolved_profile_snapshots`（P11.1）
- Profile 定义表保存可编辑的 `content_form / primary_purpose / secondary_purpose / channel_family / channel_profile_id / audience / constraints / workflow_key / rubric_key`，带 `version` 与 `updated_at`；
- Snapshot 保存不可变 JSON：`profile_json`、`rules_json`（id+version+hash+strength）、`tools_json`（id+version+启用原因）、`workflow_version`、`output_schema_version`、`rubric_version`、`prompt_version`、`model_name`、`model_config_version`、`generation_params`、`created_at`；
- Snapshot 自身带 `output_id`（可空，消融对照可为无输出实验）与 `owner_id`，一对多挂在输出下；快照只 INSERT，禁止 UPDATE。`writing_outputs.latest_resolved_profile_id` 只作当前展示指针，`output_blocks.resolved_profile_snapshot_id` 与 `ablation_experiments.snapshot_id` 指向生成/审校/实验当时的具体快照。

### 3.4 `channel_profiles`（P11.1）
- `id`、`owner_id`（系统内置可空）、`family`、`platform_key`、`version`、`spec_json`、
  `source`、`source_url`、`effective_date`、`verified_at`、`is_active`；
- 不把平台算法传闻写成硬规则；平台规范带来源与核验日期。

### 3.5 `rule_applicabilities` 与 `tool_definitions`（P11.2）
- 规则扩展表：`rule_id`、`form_scope[]`、`purpose_scope[]`、`channel_scope[]`、`stage_scope[]`、
  `strength`（hard|soft）、`source_type`（system|book|author|channel）、`content_hash`、`version`、
  `can_disable`、`conflict_note`；旧规则未配置时按现行为处理（`lib/repo/rules.ts:131-146`）。
- 工具注册表：`tool_id`、`version`、`form_scope[]`、`purpose_scope[]`、`channel_scope[]`、
  `stage_scope[]`、`min_drive_level`、`cost_level`、`uses_llm`、`has_side_effect`、
  `input_schema`、`output_schema`、`failure_fallback`。

### 3.6 关系端点与确认事件（P11.4）
- `relation_endpoints`：`relation_id`、`side`（from|to）、`target_kind`、`target_id`、
  `target_project_id`、`source_ref`、`version_id`、`content_hash`、`offset`、`length`、`snapshot_text`；
- `confirmation_events`：`id`、`owner_id`、`project_id`、`event_type`（message|action|import）、
  `source_ref`、`actor`、`created_at`、`payload_hash`；`idea_relations.confirmed_ref` 指向该表 id；
- `idea_relations` 追加：`relation_semantic`（argument|structure|source|general）、`from_endpoint_id`、`to_endpoint_id`、`origin_project_id`；不删除旧列，历史行按 related_to/general 兼容。

### 3.7 抽取候选扩展（P11.4）
- 在 `asset_extraction_suggestions` 追加：`source_version_id`、`content_hash`、`offset`、`length`、
  `dedupe_hash`（SHA-256）、`output_id`、`block_id`、`source_kind`（chapter|output_block）、`generation_source`（rule|ai）、`generation_snapshot_id`；
- 保留旧列；旧行缺失新列标「来源待核验」，不得据旧 offset 直接迁移到新正文。

### 3.8 偏好范围扩展（P11.4）
- `style_preferences` 追加：`scope_form`、`scope_purpose`、`scope_channel_family`、`scope_output_id`、
  `status`（observed|preferred|suggested|archived）、`source_event_id`、`verified_at`；
- 唯一键扩为 `(owner_id, dimension, scope_project_id, scope_form, scope_purpose, scope_channel_family, scope_output_id)`；
- 冲突按「任务明确要求 > 当前作品 > 渠道 > 目的 > 形态 > 作者全局」具体性优先，不适用不注入。

### 3.9 评价与实验扩展（P11.5）
- `evaluation_rubrics`：`id`、`owner_id`（系统可空）、`level`（universal|form|purpose|channel）、`key`、`criteria_json`、`version`；
- `evaluation_results`：`id`、`owner_id`、`output_id`、`block_id` nullable、`snapshot_id`、`rubric_id`、
  `criterion_key`、`source`（ai|author|reader|platform）、`result_text`、`evidence_refs`、`created_at`；
- 真实表名是 `ablation_experiments`（不是 `ablations`），追加：`experiment_type`（rule|purpose|channel|multi_factor）、`snapshot_id`、`rubric_version`、`condition_json`、`paired_group_id`；既有 `ablation_evaluations` 继续承载老 A/B 评价，`evaluation_results` 是任务四层评价结果，两者独立、不双写；
- 不产生综合总分；平台数据只支持人工录入/导入，不抓取。

---

## 4. 迁移与回滚策略

| 脚本 | 阶段 | 内容 | 回滚 |
|---|---|---|---|
| `scripts/p11-migrate.mjs` | 统一入口 | 只应用 0014–0017，逐版本事务与 checksum；已应用且一致则跳过；不碰 0001–0013 | 逐版本 DROP 新表/新列 |
| `db/migrations/0014_p11_core.sql` | P11.1 | writing_outputs / output_blocks / writing_task_profiles / resolved_profile_snapshots / channel_profiles | DROP 新表 |
| `db/migrations/0015_p11_rules_tools.sql` | P11.2 | rule_applicabilities / tool_definitions / workflow_definitions | DROP 新表 |
| `db/migrations/0016_p11_knowledge_closure.sql` | P11.4 | relation_endpoints / confirmation_events + relations/extraction/preferences 扩列 | DROP 新表与 ALTER 逆向 |
| `db/migrations/0017_p11_evaluation.sql` | P11.5 | evaluation_rubrics / evaluation_results + `ablation_experiments` 扩列 | DROP 新表与 ALTER 逆向 |

历史 drift：本地 `0004_p7` checksum 与文件不一致，文档明确不得放宽校验或改历史迁移（`docs/UX-7-ITERATION-REPORT.md:70`、`docs/P8-IMPLEMENTATION-PLAN.md:176`）；P11 一律用自包含助手绕开，并在导入报告登记未处理的历史孤儿数据（`docs/P8-DATA-LIFECYCLE.md:35`）。

---

## 5. 资产包 v1 → v2

- `ASSET_FORMAT` 保持 `wengao-asset-v1` 识别，新增 `ASSET_VERSION=2`；v1 导入继续接受，缺失新节按空数组处理（`lib/asset-package/service.ts:37-38,159-162,201`）。
- 项目包 v2 新增：writing_outputs、output_blocks、writing_task_profiles、resolved_profile_snapshots、rule_applicabilities、tool_definitions（注册表）、tool_selections（本次选用记录）、relation_endpoints、asset_extraction_suggestions、evaluation_results（项目范围）；
- `style_preferences` 全局行默认**不进项目包**，只在作者个人资料包导出；项目级 scope 行随项目包走；
- 对跨项目关系：项目包必须包含外部端点的最小快照（id、类型、内容摘要、来源项目、确认态）并在导入报告列出；不允许静默跳过；
- manifest 每节 sha256+count 继续校验；密钥明文正则拒绝保留（`service.ts:166-183`）；
- 导入报告必须列出：逐节计数、被跳过的节（v1 规则绑定/ablation/writing_context_snapshots）、ID 未映射行、来源待核验候选、凭证需重配警告；失败整体事务回滚。

---

## 6. 不做边界

- 不引入图数据库/向量库作为前置条件；先 PostgreSQL + 现有 BM25（`lib/agent/bm25.ts:12-37`）。
- 不复用 `works` 做 WritingOutput，不把历史 chapters 一次性转换。
- 不把 AI 建议自动写成作者确认；确认凭据必须可验证。
- 不导出任何 API Key、凭证密文、SESSION_SECRET、APP_ENCRYPTION_KEY、BACKUP_ENCRYPTION_KEY。
- 不改 0001–0013 历史迁移与 schema_migrations 记录。
