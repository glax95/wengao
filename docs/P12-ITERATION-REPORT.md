# P12 选题发现系统与创作引导 · 迭代报告（问稿）

> 依据 `requirements/wengao-p12-topic-discovery-and-guidance-requirements.md`（用户提供的需求真源）。
> 现状复核：`docs/P12-0-DOMAIN-REVIEW.md`；用户已按推荐拍板 DEC-01～DEC-07（BLK 关闭）。
> 本轮仍为本地版（REQ-003），不部署公网、不连生产库。三条不变纪律保持：无依据不落库、不给总分、核心规则作者签字；作者原话不摘要不改写。
> 报告日期：2026-12-12。

## 0. 证据口径（先说清哪些算验证过）

| 分类 | 含义 | 本轮对应内容 |
| --- | --- | --- |
| 已验证 | 真库回归 / 真实 HTTP 端到端跑过且有断言 | P12.1–P12.6 全部纯函数与真库回归、六场景 E2E、资产包 v3 往返 |
| 确定性验证 | 不调模型、按规则与真实数据算出的结果 | 选题打磨、AI 选题发现的「来源可追溯/去重/缺口」链路 |
| 需外部凭证 | 需真实模型 Key 才能证明输出质量 | AI 打磨/发现的真实模型提案分支（本轮未接，见 §5） |
| 未验证 / 未实现 | 有边界或明确不做 | 真人主观评测、外部热点研究接口、跨设备同步 |

## 1. 完成情况

| 阶段 | 交付 | 验证 |
| --- | --- | --- |
| P12.0 | 三路只读复核 + 领域模型报告 + 独立挑刺 + 七项用户拍板 | 报告落盘，Schema 闸门解除，未改代码/库 |
| P12.1 | `topics` / `topic_task_links` 表、六状态机、SHA-256 去重、owner 隔离、软删除、快速记录 API/页面、Header「选题库」与首页快速记录入口 | `check:p12-topics` 4 PASS；真实「记录→详情→删除」闭环 200 且数据已清理 |
| P12.2 | `RULE_STAGES` 扩 4 个选题阶段、八维质量框架、确定性打磨 `topic-coach`、`topic_analysis_runs` 冻结规则版本、三条选题规则种子（复用既有规则正文） | `check:p12-rubric` 6 PASS；真库阶段筛选与硬规则保留 |
| P12.3 | 有来源的选题发现（`topic-discovery`）、`topic_discovery_runs` 幂等、`topic_recommendations` 临时候选、保存才入选题库、轻量反馈；资料不足明说 | `check:p12-discovery` 4 PASS；真实思想卡发现出 1 条含 3 个真实来源的候选 |
| P12.4 | 一题多作、`writing_outputs.primary_topic_id`、来源快照冻结、同步预览只列变化、删除任务不删选题、convert 必填价值承诺与 CTA | `check:p12-derive` 4 PASS；`check:p12-e2e` 场景 D |
| P12.5 | 三层帮助（帮助中心 12 主题 / 首次引导三选一 / 情境提示）、示例项目明确标注演示且不入库不入检索、首页四件事 | `check:p12-help` 4 PASS |
| P12.6 | 六场景 E2E + 删除安全、资产包 v3（topics 三节）、全量门禁、源码包同步 | `check:p12-e2e` 7 PASS；`check:p8-assets`/`check:p11-assets` 全绿；资产包 v1/v2 兼容 |

## 2. 关键设计决策

- **一套 Topic，不是平行系统**：一句话灵感就是 `inbox` 状态的 Topic（`manual_capture`），随手记录不调模型、不建项目；`raw_input` 原文任何阶段不被 AI 覆盖。
- **owner 级跨项目**（DEC-01）：灵感先落个人选题库，确认派生任务时才选项目。项目资产包只带「派生过本项目任务」的选题，不把作者整个选题库夹带进单本稿子。
- **一个任务一个主选题**（DEC-02，0022 修正）：`topic_task_links` 用 `(output_id) WHERE is_primary` 部分唯一索引；一个选题可派生多个任务，每个任务只有一个主选题。`writing_outputs.primary_topic_id` 是可空指针，旧作品/直接创作保持 NULL。
- **软删除可恢复**（DEC-03）：`archived_at` 标记归档；删选题不误删任何 Writing Task / 思想资产，E2E 有专门断言。
- **规则一套表**（DEC-05 相关）：选题规则复用 `rule_applicabilities.stage_scope`（`text[]`，无需改表），扩展 `RULE_STAGES` 加 `topic_discovery/topic_evaluation/topic_development/research`；硬底线规则（来源/签字/禁止编造）不可关闭。`resolveTopicRules` 会先幂等调 `ensureRuleCatalog`，老账号也有种子。
- **确定性优先，不冒充 AI**（DEC-04 的诚实落地）：AI 打磨与发现的默认路径是「规则 + 真实检索结果」的确定性整理，`source` 恒为 `deterministic`，明确返回「不是模型生成、没有新增来源事实」。模型提案分支保留同一校验闸门但本轮未接真实模型。
- **AI 建议一律 pending**（ DEC-04 相关）：发现的推荐先存 `topic_recommendations`（`suggested`），只有作者点保存才创建 Topic；重复/无来源的候选拒绝保存，只提示不删除；反馈轻量可恢复。
- **空结果明说**：没有个人知识资产时返回「资料不足、不会凭空生成」，不编造选题。
- **新手引导不设权限**：首次三选一可跳过、可重开，状态存 localStorage，只做引导不作访问门槛；示例项目静态演示、不写真实库、不进检索。**实现偏差见 §5 的 DEC-06 条**。

## 3. 数据库迁移（全部追加式，可回滚）

| 迁移 | 内容 | 回滚 |
| --- | --- | --- |
| `0018_p12_topics.sql` | `topics`（原文/结构化字段/状态/来源/去重指纹/软删除）、`topic_task_links`（一题多任务、一任务一主选题） | 删两表；无外键引用既有表 |
| `0019_p12_topic_analysis.sql` | `topic_analysis_runs`（规则版本与提案快照冻结） | 删表 |
| `0020_p12_discovery.sql` | `topic_discovery_runs`（requestKey 幂等）、`topic_recommendations`（临时候选与反馈） | 删两表 |
| `0021_p12_topic_tasks.sql` | `writing_outputs.primary_topic_id` 可空列 | `DROP COLUMN` |
| `0022_p12_fix_primary_link.sql` | 修正部分唯一索引：`(output_id) WHERE is_primary`（原 0018 误建在 topic_id 上） | 重建原索引 |

`scripts/p12-migrate.mjs` 逐版本事务应用，已应用且 checksum 一致则跳过；0001–0017 未改动（0018 因 checksum 锁定，修正索引走 0022 而非改原文件）。迁移前备份真实库：`backups/wengao-20261212-142602.json`（附 `.sha256`）。

## 4. 门禁结果

| 检查 | 结果 |
| --- | --- |
| `npm run typecheck` | 0 error |
| `npm run lint` | 0 warning / 0 error |
| `npm run check` | 43 PASS / 0 FAIL / 1 WARN（既有 DEBT-001 组件体积） |
| `NODE_OPTIONS= npm run build` | 成功 |
| P12 六套（topics/rubric/discovery/derive/help/e2e） | 全绿（4/6/4/4/4/7 PASS） |
| P11 七套（classification/profile/output/rules/forms/eval + ux7-nav） | 全绿，无回归 |
| P8/P11 资产包（`check:p8-assets`/`check:p11-assets`） | 全绿，v1/v2 兼容 |
| 资产包 v3 | 15 节导出、无 owner id、无全局偏好、留档节逐条报告 |

## 5. 已知问题、边界与未实现（不冒充完成）

- **AI 真实模型分支未接**（DEC-04 的部分落地）：按需求 §7 的发现与打磨允许用模型，但当前提交只做确定性实现。`coach` 路由 `modelProposal` 固定为 null、`source` 恒为 `deterministic`；发现走真实 BM25 检索而非 `runTurn + invokeModel`。这是「不冒充 AI」纪律下的诚实降级，原型可演示、可追溯，但**不能宣称真实模型选题质量已验证**。接真实模型需走 `invokeModel` 统一配额/审计并补模型评测（需外部凭证）。
- **外部热点/舆情研究不实做**：需求 §15 明确「全网自动热点爬取」不在范围；`source_type` 预留 `external_research` 枚举值但不抓取任何外部数据。
- **真人主观评测未做**：八维选题质量是否贴合作者、引导是否降低上手成本，需真实作者参与（延续 DEBT-018）。
- **DEC-06 实现偏差（已在报告标明）**：领域报告推荐「owner 级 `onboarding_state` 表」，实际用 localStorage（`wengao-p12-onboarding-v1`）。需求 §8/§12.6 只要求「不重复弹窗、可跳过、可重开」，localStorage 满足这些；代价是引导"已看过"状态不跨设备同步，且清浏览器数据后会重新出现。未建表、未新增迁移，属刻意选择而非遗漏。
- **选题规则种子为复用正文**：DEC-05 选了「扩展规则 check 而非新增规则」，三条选题阶段规则复用 claim/evidence/framework 正文，只在适用范围上区分阶段，不复制规则库。
- **资产包选题仅留档**：v3 导出 topics 三节，但导入端按 owner 级资产只留档、不静默重建选题（写进导入报告）；跨机迁移后需作者手动确认录入，避免伪造归属与确认态。
- **迁移边界延续**：P11 的 DEBT-022（项目规则绑定/消融节留档）、DEBT-017（生产 Neon 事务）、REQ-002（公网部署）、DEBT-018（真人评测）仍未解决。

## 6. 不在本轮范围（需求 §15）

不做热点爬取/舆情监控、自动发布、内容日历与团队协作、十几种以上选题分类、每平台独立 Agent、重做 P11 形态/目的/渠道、重做 P10 知识底层、让 AI 自动决定选题入选、新建平行选题规则系统、大规模 UI 重构或更换前端框架。
