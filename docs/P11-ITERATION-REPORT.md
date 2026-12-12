# P11 写作任务配置系统与多形态创作 · 迭代报告（问稿）

> 依据 `requirements/wengao-p11-writing-profile-and-multiform-requirements.md`。  
> 实施方案：`docs/P11-IMPLEMENTATION-PLAN.md`；领域模型：`docs/P11-DOMAIN-MODEL.md`；分类目录：`docs/P11-PROFILE-CATALOG.md`。  
> 本轮仍为本地版（REQ-003），不部署公网、不连生产库。三条不变纪律保持：无依据不落库、不给总分、核心规则作者签字；作者原话不摘要不改写。

## 1. 完成情况

| 阶段     | 交付                                                                               | 验证                                                                                                 |
| ------ | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| P11.0  | 三路只读复核 + 三份规格 + 独立挑刺 + 五项用户拍板（BLK-006）                                           | 规格定稿，Schema 闸门解除                                                                                   |
| P11.1  | 四形态/六目的/七渠道族、多 WritingOutput、结构化块版本、不可变 Profile 快照、旧长篇只读适配、输出导出导入、渠道 Profile     | `check:p11-classification` 4 / `check:p11-output` 4 / `check:p11-profile` 3 / `check:p11-assets` 8 |
| P11.2  | 规则适用范围与强度、Rule Resolver、Tool Registry（定义/选用分离）、解析结果写入快照、加载说明与冲突展示                | `check:p11-rules` 7，`check:rules` 9 无回归                                                            |
| P11.3  | 四形态输出 Schema（20 块类型）、按块 TRACE、逐块确认、取消 300–600 字硬编码                               | `check:p11-forms` 10，`check:p9-draft` 6 无回归                                                        |
| P11.4a | 真实确认凭据（confirmation_events）、关系端点（含知识源/消息/输出块）、证据语义收窄、跨项目按端点清边                    | `check:p11-closure` 7                                                                              |
| P11.4b | 精确 offset 与 SHA-256 去重、AI 建议一律 pending、事务内条件处置、六维偏好与反馈、BM25 个人知识进 WritingContext | `check:p11-preference` 8，P10 四套无回归                                                                 |
| P11.5  | 四层评价（无总分）、来源分离、四种实验类型、条件与快照固定、配对盲评                                               | `check:p11-eval` 7，`check:ablation` 无回归                                                            |
| P11.6  | 资产包 v2（32 节）、导入报告、作者个人资料包、v1 兼容                                                  | `check:p11-assets` 15 / `check:p8-assets` / `check:p11-personal-package` 8                         |

## 2. 关键设计决策

- **多输出而不是多项目**：`Project` 仍是主题/思想空间，`WritingOutput` 承载具体交付物；`works` 保持增长档案语义，不复用。历史 `chapters` 只读适配为默认 `long_form`，不回填、不转换。
- **快照一对多且不可变**：每次生成/审校/消融新增快照，`output_blocks.resolved_profile_snapshot_id` 回指生成时条件；触发器与仓储双层禁止 UPDATE。
- **规则与工具是数据不是提示词**：规则带 form/purpose/channel/stage/strength 适用范围；工具分「定义」与「本次选用」两张表，不把所有工具塞进一次调用；系统硬规则不可被普通偏好关闭。
- **关系归属为 owner 级个人思想网络**：`project_id` 只记录创建场景；删除按端点双向清边，跨项目关系不悬空。`related_to` / `derives_from` / `sourced_from` 永远不会自动升级为论证证据。
- **AI 建议不冒充作者**：抽取的 AI 结果、关系建议、评价结果都标 `ai` 且 pending；确认必须引用真实消息或操作事件；评价不给总分，平台数据只能人工录入。
- **偏好具体性优先**：输出 > 渠道 > 目的 > 形态 > 项目 > 全局；`observed` / `suggested` 不进 Prompt；反馈只记录不固化。
- **资产包 v1/v2 双兼容**：格式名保持 `wengao-asset-v1` 以识别旧包，版本升到 2；缺节按空数组，无法映射的行写进导入报告而不是崩溃或静默丢弃。

## 3. 数据库迁移（全部追加式）

| 迁移                               | 内容                                                                                                                |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `0014_p11_core.sql`              | writing_outputs / output_blocks / writing_task_profiles / resolved_profile_snapshots / channel_profiles           |
| `0015_p11_rules_tools.sql`       | rule_applicabilities / tool_definitions / tool_selections / workflow_definitions                                  |
| `0016_p11_knowledge_closure.sql` | relation_endpoints / confirmation_events + idea_relations、asset_extraction_suggestions、style_preferences 扩列与新唯一索引 |
| `0017_p11_evaluation.sql`        | evaluation_rubrics / evaluation_results / blind_reviews + ablation_experiments 扩列                                 |

`scripts/p11-migrate.mjs` 自包含应用，逐版本事务，已应用且 checksum 一致则跳过；0001–0013 未被改动，历史 0004_p7 checksum drift 未放宽。

每阶段迁移前均备份真实库：`backups/wengao-20261212-035234.json`、`-044428.json`、`-051623.json`、`-061534.json`，均附 `.sha256`。

## 4. 门禁结果

| 检查                                                                                                | 结果                                          |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `npm run typecheck`                                                                               | 0 error                                     |
| `npm run lint`                                                                                    | 0 warning / 0 error                         |
| `npm run check`                                                                                   | 43 PASS / 0 FAIL / 1 WARN（既有 DEBT-001 组件体积） |
| `NODE_OPTIONS= npm run build`                                                                     | 成功                                          |
| P8 九套 / P9 六套 / P10 四套                                                                            | 全绿，无回归                                      |
| P11 七套（classification/output/profile/rules/forms/closure/preference/eval/assets/personal-package） | 全绿                                          |
| 既有 p7 / pipeline / llm / workbench / rules / guest / token / ux* / ablation / polish / growth     | 全绿                                          |

## 5. 遗留与边界（不冒充完成）

- **真人评测未做**：四种形态的实际写作质量、偏好是否更贴合作者、跨项目检索收益、盲评量表，均需真实作者参与；脚本只采集客观指标（延续 DEBT-018）。
- **真实模型**：P11 新增路径的确定性回归不调真实模型；真实模型主链路仍走受控 `check:model:live` / `check:p7:live`。
- **资产包仍有留档不迁移**：项目规则绑定、消融节、旧上下文快照只导出留档，跳过并写入导入报告；系统级规则适用范围不随项目包迁移。
- **盲评配对组**导入后重建新组 id，跨包配对不保证连续。
- **阻塞**：公网部署 REQ-002、生产 Neon 事务 DEBT-017、真实用户验收 DEBT-018 仍未解决。
- **不做**：不重做 UX-7；不为每个渠道新增 Agent；不引入向量库/图数据库；不抓取平台数据；不开放注册与跨设备同步。
