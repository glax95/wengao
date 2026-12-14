# 问稿 P15.0 现状复核与系统设计

- 阶段：P15.0（P15 前置只读复核）
- 日期：2026-12-14
- 依据：`requirements/wengao-p13.8-p15…` 第四部分（§23–§30）与第五部分（§31–§34）
- 前置：P13.8 已在 `f3a3845` 完成、P14 已在 `e5a301e` 完成并通过质量评测；本阶段**未改任何业务代码**，只核对真实 Schema 与调用链，产出风险矩阵与数据/API 设计。
- 复核方法：三路独立只读探索（P10 思想资产与关系 / P12 选题与 P11 写作任务 / P13 记录与 LLM 复用模式），逐条回到源码 `file:line` 交叉验证。

---

## 1. 结论摘要

需求 §23 的产品边界是「AI 只能提出解释和假设，不能替用户定义思想；作者掌握最终解释权」。核对现有实现后确认：

| 需求意图 | 现状 | P15 处置 |
| --- | --- | --- |
| 六维思想回顾（§24） | 无结构化洞察实体；仅有 P3 作品复盘 `lib/agent/retrospective.ts` 与 P13.4 周回顾（确定性、无六维洞察） | **新建**洞察实体与生成链，复用 invokeModel 与周回顾的指纹机制 |
| 思想关系（§25.2 七类） | `ideaRelations` 已完整支持 7 类 + `source` + `status` + `confirmedRef` + 真实确认事件 | **直接复用，不建第二套关系表**；仅补观点演变时间线 |
| 观点演变（§25.3） | `dailyEntryEdits` 保留记录编辑史，但无「思想对象前后表达」视图 | **新建**演变事件表，保留前后原文与来源，不覆盖旧观点 |
| 记录→选题（§26） | `topics` + `createTopic`（60s 幂等）、`weeklyReviewTopics`（稳定键一对一）、`deriveTaskFromTopic`→P11 已闭环 | **新建派生候选**，确认后走现有 `createTopic` / `deriveTaskFromTopic`，不建选题实体 |
| 成长反馈（§27） | 有 `check-growth*` 的作品复盘，属于「单作品数据复盘」，不是跨期可观察变化 | **新建**成长报告，强制评价来源分离，不给总分 |
| 来源引用（§28.2） | `EvidenceRef`（message/idea_card/knowledge_source/writing_output）在 P14 已用于问题引用；`sourceFingerprintOf` 在 P13.8 已用于周回顾 | **扩展**为 typed 五类引用（增加 `daily_entry`/`topic`），复用指纹函数与 owner 校验 |
| 异步任务（§28.4） | 无通用异步任务表 | **新建** P15 任务表（状态、重试、取消、幂等键） |

---

## 2. 逐条复核（需求 §32「先复核再改代码」）

### 2.1 可复用资产（代码已确认）

1. **思想资产与状态**：`lib/db/schema.ts:255` `ideaCards`，`status=pending|confirmed|excluded`（:274）、`objectType`（:273）、`sourceRef`/`confirmedRef`（:267/:277）。AI 候选不进已确认资产的约束已经存在。
2. **七类关系**：`lib/db/schema.ts:393` `ideaRelations`，`relationType` 注释（:401）正好是 supports / refutes / derives_from / depends_on / contradicts / related_to / sourced_from，覆盖 §25.2 七类；`source`+`status`+`confirmedRef`（:403–406）区分 AI 建议与作者确认；`lib/agent/relation-types.ts:8-16` 类型常量；`lib/repo/idea-relations.ts:115` `confirmIdeaRelation`、:142 `confirmIdeaRelationWithEvent` 保存真实操作事件，:152 `rejectIdeaRelation`，:209 `listRelationViews`，:262 `queryIdeaNetwork`。
3. **来源指纹**：`lib/p13/idempotency.ts:36` `entryTextHashOf`、:45 `sourceFingerprintOf`（排序后 `id:hash` 取摘要），`lib/repo/weekly-reviews.ts:88` 已实现「指纹相同复用、变化产新版本、旧版保留」。
4. **记录原文保护**：`lib/db/schema.ts:1752` `dailyEntries`，`payloadHash`（:1761）、`entryVersion`（:1763）、`deletedAt`（:1768）；`lib/repo/daily-entries.ts:51` `requireActiveEntry` 统一软删除校验。AI 不写回原文。
5. **选题与任务闭环**：`lib/repo/topics.ts:109` `createTopic` 同 hash 60 秒幂等；`lib/db/schema.ts:1890` `weeklyReviewTopics` 已实现「回顾要点→一个有效 Topic」稳定键幂等；`app/api/topics/[id]/tasks/route.ts:16` → `lib/repo/topic-tasks.ts:28` `deriveTaskFromTopic` → `lib/p12/topic-to-task.ts:43/:71` 冻结 Profile 快照 → P11 写作任务；分类枚举在 `lib/p11/taxonomy.ts:6-16`（4 形态 / 6 目的 / 7 渠道族）。
6. **模型调用范式**：`lib/llm/invoke.ts:91` `invokeModel`（占额、有限重试、逐次审计、refund/markBusinessInvalid 幂等闭包）；`lib/agent/coach-generation.ts:32-46` Zod schema、:141 `qualityGate` 服务端白名单、:188 有限业务重试、:24-25 输入字符与输出 token 硬顶——完整可照搬到 P15 洞察生成。
7. **不可信文本包装**：`lib/agent/untrusted.ts` `wrapUntrustedData`，P14 已用于把作者记录与外部资料标为数据而非指令。
8. **owner 隔离**：`lib/auth/session.ts:7/:18` `getOwnerId`/`requireOwnerId`；Repository 首条件恒为 `eq(ownerId, …)`（`lib/repo/daily-entries.ts:304` 等）。
9. **迁移约定**：`scripts/migrate.mjs` 基线 + `db/migrations/*.sql` 文件名升序、单事务 + advisory lock、SHA-256 checksum 记入 `schema_migrations`；`scripts/p13-migrate.mjs:9` `VERSIONS` 白名单当前到 `0030_p14_turn_results`，只追加不回填。
10. **测试骨架**：`scripts/check-p14-1-intent.mjs` / `check-p13-8-idempotency.mjs` 的「读 `.env.local` → `ts-test-loader` → UUID owner 造数 → repo 断言 → SQL 直查 → finally 清理 → pass/fail 汇总」。

### 2.2 差异与不一致（以真实源码为准）

| 需求表述 | 真实源码 | 兼容方案 |
| --- | --- | --- |
| §24.3 洞察含 `evidenceRefs`/`confidence`/`authorStatus` | 无现成洞察表；`EvidenceRef` 只覆盖 4 类且不含 `daily_entry`/`topic` | 扩展 typed 引用到 5 类，服务端按 owner + 对象状态校验，字段语义沿用需求命名 |
| §25.2 关系「必要时扩展」 | 7 类关系、通用端点 `relationEndpoints`（:427）、语义字段 `relationSemantic`（:409）均已存在 | 不扩展关系表；P15 只新增「观点演变事件」，关系建议走 `addIdeaRelation` 的 pending 态 |
| §26.2「从一条记录发展成选题」 | 已有 `sourceType='user_prompted'` 与 `sourceRefs`，但无「记录→候选→确认」中间态 | 新建 `topic_candidates`（派生、非选题），确认后调 `createTopic`，`sourceRefs` 写回真实记录 id |
| §27.4 评价来源含「真实读者反馈/平台数据」 | `WorkMetric` 只有 manual/file 两类来源，无读者反馈实体 | 成长报告用 `sourceKind` 显式标注五类来源；没有真实读者/平台数据时对应维度不展示，绝不把 AI 分析当读者反馈 |
| §28.4 异步任务 | 无通用任务表 | 新建 P15 专用任务表，含 `pending/running/done/failed/cancelled`、幂等键、取消标志 |

### 2.3 明确不做（边界）

- 不做心理测评、人格诊断、情绪/智力/心理健康推断（§23.1、§27.2）。
- 不以记录数量判成长、不给总分/百分比（DESIGN.md 第 6 条硬约束、§27.5）。
- 不把 AI 洞察写回 `daily_entries.raw_input` 或已确认 `idea_cards`。
- 不自动创建 Topic / WritingTask；必须作者确认（§24.2B、§26.5）。
- 不在本轮做 UI/UX 美化或改导航（需求 §0「重要约束」）；只提供必要的功能入口。
- DEBT-029「两周真实用户验证」仍是外部条件，本阶段不能代填主观指标；质量评测用授权脱敏样本 + 人工抽样报告如实标注边界。

---

## 3. 风险矩阵

| 编号 | 风险 | 证据 | 影响 | 缓解 |
| --- | --- | --- | --- | --- |
| R1 | AI 洞察被当成事实或对作者定性 | §23.1 明确禁止 | 产品原则破坏 | 每条洞察强制 `evidenceRefs` 或显式 `isHypothesis`；`interpretation` 与 `title/summary` 分字段；UI 文案禁用定性判断 |
| R2 | 来源引用指向软删除/跨 owner 对象 | `dailyEntries.deletedAt`、`topics.archivedAt` | 跨用户泄露或悬空引用 | 入库与读取两次校验 owner + 活动状态；失效来源标 `sourceInvalidated`，不删洞察、不改原文 |
| R3 | 同一批来源重复调用模型、重复扣费 | §24.5 / §28.4 | 成本失控 | `sourceFingerprint` + `configVersion` 命中即复用；任务幂等键 `(owner, periodKey, fingerprint, configVersion)` 唯一 |
| R4 | 生成任务卡在 running / 重复创建洞察 | §28.4 | 僵尸任务、重复数据 | 状态机 + `lease` 超时回收 + 取消检查点 + 洞察唯一键；失败退款走 invokeModel 幂等闭包 |
| R5 | Prompt 注入（记录文本伪装指令） | §29 | 输出被劫持 | 全部来源经 `wrapUntrustedData`；SYSTEM 明确声明数据非指令；服务端 Zod + 白名单二次校验 |
| R6 | 观点变化被自动判定为「改变立场」 | §24.2D / §25.4 | 替作者定义思想 | 冲突/变化洞察 `authorStatus` 默认 `unseen`，必须作者确认；展示同时给前后原文与时间 |
| R7 | 重复建设关系/选题/写作实体 | §28.1 / §32.3 | 数据分裂 | 本设计所有关系与选题均复用现有表；新增表只承载「派生洞察/候选/任务/时间线」 |
| R8 | 记录不足仍生成「长期关注」 | §24.2A / §30.2 | 虚构规律 | 单条记录或单一日期不产出长期主题洞察；置信标签为 low 且明确「样本不足」 |

---

## 4. 数据模型设计（追加式迁移 0031 / 0032）

> 只新增表，不改任何已锁定迁移；`scripts/p13-migrate.mjs` 的 `VERSIONS` 追加 `0031_p15_insights`、`0032_p15_evolution_and_growth`。

### 4.1 `thought_reviews`（回顾运行/版本）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| id | uuid PK | |
| ownerId | uuid NOT NULL | 首查询条件 |
| periodKey | text NOT NULL | `week:2026-W50` / `month:2026-12` / `custom:<from>:<to>` |
| version | integer NOT NULL | 同 periodKey 递增，旧版保留 |
| scopeJson | jsonb NOT NULL | 时间范围 + 记录类型过滤（§29 范围限制） |
| sourceIds | jsonb text[] NOT NULL | 参与的真实来源 id |
| sourceFingerprint | text NOT NULL | 复用 `sourceFingerprintOf` |
| sourceVersions | jsonb NOT NULL | `[{id,type,textHash,at}]` 说明基于哪个版本 |
| configVersion | text NOT NULL | `p15.1-rule-v1` / `p15.1-ai-v1` |
| modelName / promptVersion | text | 规则型为空字符串 |
| status | text | `done` / `degraded`（无来源或模型不可用） |
| createdAt | timestamptz | |

唯一：`(ownerId, periodKey, version)`；索引 `(ownerId, periodKey, createdAt desc)`。

### 4.2 `thought_insights`（结构化洞察）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| id | uuid PK | |
| ownerId / reviewId | uuid NOT NULL | |
| insightType | text NOT NULL | `focus` / `new_idea` / `relation` / `conflict` / `open_question` / `opportunity`（§24.2 A–F） |
| title / summary / interpretation | text | interpretation 是 AI 解释，与事实字段分离 |
| evidenceRefs | jsonb NOT NULL | typed 引用 `[{type,id,excerpt?}]`，type ∈ daily_entry / idea_card / topic / writing_output / knowledge_source |
| evidenceExcerpts | jsonb NOT NULL | 逐字原文片段，服务端校验确实存在于来源文本 |
| confidence | text | `low` / `medium` / `high` + 明确「质量等级，非统计概率」 |
| isHypothesis | boolean | 无来源推断时为 true，展示必须标「假设」 |
| authorStatus | text | `unseen` / `accepted` / `partial` / `corrected` / `rejected` |
| authorNote | text | 作者纠正/拒绝说明，不反向改原文 |
| dedupeKey | text | 同 review 内去重用 |
| createdAt / updatedAt | timestamptz | |

唯一：`(reviewId, insightType, dedupeKey)`；索引 `(ownerId, insightType, authorStatus)`。

### 4.3 `insight_feedback_events`（作者反馈历史）

保存每次认可/纠正/拒绝，append-only；不修改原始记录。字段：`id / ownerId / insightId / fromStatus / toStatus / note / createdAt`。

### 4.4 `thought_evolution_events`（观点演变）

字段：`id / ownerId / ideaCardId / phase`（earliest / supplement / evidence / counterexample / correction / current）`/ beforeText / afterText / sourceRefs jsonb / at`。旧观点不覆盖；展示时同时给前后原文与时间（§25.3/§25.4）。

### 4.5 `p15_topic_candidates`（记录→选题候选，派生）

字段：`id / ownerId / reviewId? / sourceRefs jsonb / title / why / coreAngle / audience / suggestedForms text[] / suggestedPurposes text[] / suggestedChannels text[] / evidenceGaps text[] / status`（pending/confirmed/rejected）`/ topicId uuid? / dedupeKey / createdAt`。唯一 `(ownerId, dedupeKey)`；确认后写 `topics.id` 并回填 `topicId`，重复确认幂等。

### 4.6 `growth_reports` 与 `p15_jobs`

- `growth_reports`：`id / ownerId / periodFrom / periodTo / sourceKind`（system|ai|owner_confirmed|reader|platform）`/ dimensions jsonb`（每维含 before/after 具体例子、来源、计算方式）`/ hiddenDimensions text[] / sourceFingerprint / configVersion / createdAt`。不给总分。
- `p15_jobs`：`id / ownerId / jobType`（review|growth）`/ idempotencyKey / status / attempts / lastError / cancelRequested / leaseUntil / resultRef / createdAt / updatedAt`。唯一 `(ownerId, idempotencyKey)`。

---

## 5. API 设计（App Router Route Handlers）

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/p15/review?period=…` | 读取指定周期最新回顾（含洞察、来源、作者状态） |
| POST | `/api/p15/review` | 生成回顾；body `{period, scope, mode: 'rule'|'ai'}`，先查指纹缓存再建任务 |
| GET | `/api/p15/insights/[id]/sources` | 查看单条洞察来源与原文片段（§24.6） |
| POST | `/api/p15/insights/[id]/feedback` | `{verdict, note}` 认可/部分认可/纠正/拒绝，append 事件，不动原文 |
| POST | `/api/p15/relations` | 基于 relation 洞察创建 `ideaRelations`（pending、source=ai），作者再走 P10 确认 API |
| GET | `/api/p15/evolution?ideaId=…` | 观点演变时间线 |
| POST | `/api/p15/topic-candidates` | 由单/多条记录生成候选 |
| POST | `/api/p15/topic-candidates/[id]/confirm` | 作者确认→调 `createTopic`→回填 topicId（幂等） |
| GET | `/api/p15/growth?from=&to=` | 成长报告（可隐藏维度） |
| POST | `/api/p15/growth/dimensions/[key]/hide` | 隐藏/恢复维度 |
| GET / POST / DELETE | `/api/p15/jobs/[id]` | 查询任务、重试、取消 |

所有写接口：`requireOwnerId` + Repository owner 校验 + Zod 输入上限；读接口对软删除来源标记 `sourceInvalidated`，不返回跨 owner 数据。

---

## 6. 生成与成本纪律

- **默认规则型**：主题聚类用记录类型 + 关键词 + 时间分布统计，零模型调用（§24.5）；AI 深度回顾必须 `mode:'ai'` 显式触发。
- **来源分批**：单次输入 ≤ 12000 字符、最多 40 条来源，超出提示缩小范围；不把所有历史塞进一个 Prompt。
- **复用 invokeModel**：占额/重试/审计/退款不另起链路；输出 `maxTokens ≤ 1024`；记录 `model/promptVersion/tokenEstimate/latencyMs/promptHash`。
- **质量门禁**：Zod 结构化校验 → 来源白名单（必须是本次 scope 内真实 id）→ 忠实度检查（片段逐字存在于来源）→ 禁用定性措辞；不过则有限重试 2 次，仍不过降级为规则型并如实标注，不冒充 AI。
- **缓存**：`sourceFingerprint + configVersion` 命中直接复用同版本洞察，不重复调用模型。

---

## 7. 测试计划（每阶段配套）

| 套件 | 覆盖 |
| --- | --- |
| `check-p15-1-review` | 六维产出、来源可展开、原文不可覆盖、作者状态、指纹缓存、新来源新版本、旧版可读、Prompt 注入、样本不足不产长期主题 |
| `check-p15-2-relations` | 复用七类关系、AI 建议 pending、真实确认事件、语义相似不自动升级、演变前后原文+时间、owner 隔离 |
| `check-p15-3-topics` | 单/多条记录候选、真实来源、确认后建 P12 Topic、重复确认幂等、Topic→P11 任务、软删除来源 |
| `check-p15-4-growth` | 可观察维度、前后具体例子、来源分离、隐藏维度、不因记录多判成长、无人格推断 |
| `check-p15-5-jobs` | 状态机、失败重试、取消、僵尸回收、幂等不重复扣费/不重复洞察 |
| `check-p15-6-eval` | §30.2 十类样本的结构化评测 + 人工抽样台账骨架 |

---

## 8. 变更记录

- 2026-12-14：P15.0 只读复核完成，未改业务代码。设计按上述 0031/0032 追加迁移与 11 个 API 落地；下一步进入 P15.1。
