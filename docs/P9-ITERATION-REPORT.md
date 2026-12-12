# P9 AI 思想写作能力升级 · 迭代报告（问稿）

> 依据 `/Users/gaoxing/Downloads/wengao-p8-p10-non-ux-iteration-requirements.md` 第二部分 §11–16。
> 实施方案：`docs/P9-IMPLEMENTATION-PLAN.md`。本轮只做本地版（REQ-003），不部署公网、不连生产库。
> 三条不变纪律保持：无依据不落库、不给总分、核心规则作者签字；作者原话不摘要不改写。

## 1. 完成情况总览

| 阶段 | 目标 | 交付 | 验证 |
|---|---|---|---|
| P9.0 | 只读盘点与 L3 方案 | `docs/P9-IMPLEMENTATION-PLAN.md`（两路探索：角色/检索/门禁、数据/知识/DNA） | 方案定稿，不先改码 |
| P9.1 | 思想教练：上下文驱动追问 | `lib/coach/context-questions.ts`、`lib/repo/coach-questions.ts`、`0009_p9_coach.sql`、`handleCapture` 改造 | `check:p9-coach` ALL PASS（5 组） |
| P9.2 | 结构编辑：论证结构设计 | `lib/agent/outline-schema.ts`、`handleOutline` 改造 | `check:p9-outline` ALL PASS（5 组） |
| P9.3 | 研究员：可评估混合检索 | `lib/agent/bm25.ts`、`0010_p9_search.sql`、`scripts/data/p9-retrieval.json`、研究路径改造 | `check:p9-search` 指标严格提升（见 §3） |
| P9.4 | 起草质量控制 | `lib/agent/draft-spec.ts`、`lib/agent/draft-check.ts`、`handleDraft` 改造 | `check:p9-draft` ALL PASS（6 组） |
| P9.5 | 批判编辑：门禁 + 模型意见 | `lib/agent/review-ai.ts`、`lib/repo/review-comments.ts`、`0011_p9_review.sql`、`handleReview` 改造 | `check:p9-review` ALL PASS（6 组） |
| P9.6 | 角色调用与成本治理 | `lib/agent/roles.ts` 契约、`lib/agent/cost.ts`、`lib/repo/cost.ts`、`0012_p9_cost.sql`、审计扩列 | `check:p9-cost` ALL PASS（4 组） |

## 2. 关键实现决策

- **确定性优先**：主编只做编排、研究员只做确定性检索，二者 `modelCapable=false`；无关任务与无素材任务不触发模型调用。六角色均有 I/O Schema、调用条件、诚实降级与每轮调用预算。
- **候选 ≠ 资产**：P9.1 候选问题落 `coach_questions`，只有作者确认才落 `idea_cards`；模型不可用时退回规则问题并明确标注来源，不伪造智能回应。
- **结构仍先提议**：P9.2 输出 `ArgumentOutline` 经 Zod 校验才入库，仍写 `outline_proposals`，作者确认前不建正式章；伪造/越权 `sourceRefs` 服务端剔除，无来源章标「待补充」，反例与限制条件不丢。
- **检索不追新**：纯 TS BM25（中文 2-gram + 英文词），不引入新依赖；EmbeddingProvider 默认 null、不绑定供应商；未做 reranker。
- **忠实度与 TRACE 分离**：P9.4 六维检查（fidelity/source/omission/factRisk/logic/expression）不给总分；无来源数字标「待确认」，建议不自动覆盖原文；记录 `promptVersion`。
- **意见与门禁分开**：P9.5 模型意见 `source=ai`、确定性门禁 `source=rule`，同一章节并存互不覆盖；偏好单列 `preference`，不得伪装成事实错误；拒绝必须给原因且不可再改。
- **不编造金额**：P9.6 成本统计只输出真实 token、调用次数、耗时、供应商/模型；无价格表时不产生费用字段，token 估算仅用于无 usage 的下界估计。

## 3. 检索评测结果（`check:p9-search`）

固定 30 条中文人工标注查询，不注入 fetch、不调真实模型：

| 指标 | 关键词基线 | 混合检索 | 结论 |
|---|---|---|---|
| Precision@5 | 0.20 | 0.20 | 不下降 |
| Recall@5 | 1.00 | 1.00 | 不下降 |
| MRR | 0.50 | **1.00** | 严格提升 |
| 来源引用准确率 | 1.00 | 1.00 | 不下降 |
| 反证召回率 | 1.00 | 1.00 | 不下降 |

## 4. 数据库迁移

`scripts/p9-migrate.mjs` 自包含应用 `0009`–`0012`，不触碰 `0001`–`0008`，不修改历史 `schema_migrations` checksum：

- `0009_p9_coach.sql`：`coach_questions`（候选/上下文引用/提出原因/dedupe_key/来源/状态）。
- `0010_p9_search.sql`：`knowledge_chunks` 与知识源同步状态字段。
- `0011_p9_review.sql`：`review_comments`（句段定位/分类/来源/作者处置/拒绝原因）。
- `0012_p9_cost.sql`：`llm_calls` 追加 `agent_role`/`prompt_version`/`token_estimate`（旧行 NULL/0，纯追加可回滚）。

## 5. 全量门禁

| 检查 | 结果 |
|---|---|
| `check:p9-search` / `check:p9-coach` / `check:p9-outline` / `check:p9-draft` / `check:p9-review` / `check:p9-cost` | 六套全绿 |
| `npm run typecheck` | 0 error |
| `npm run lint` | 0 warning / 0 error |
| `npm run check` | 43 PASS / 0 FAIL / 1 WARN（既有组件体积技术债 DEBT-001） |
| P8 九套回归 | 已随 P8 收尾全绿；P9 未改 P8 的配额/任务/幂等/删除/密钥/追踪路径 |

## 6. 遗留与不做边界

- **真人评价未做**：P9.1 追问相关性/启发性/重复率、P9.4 20–30 固定写作任务的人类抽样与作者盲评、个性化提升对照评测，均需真实作者参与；脚本不代填、不冒充通过（延续 DEBT-018）。
- **真实模型质量评测**：P9 新增路径的确定性回归不调真实模型；真实模型主链路仍走受控 `check:model:live` / `check:p7:live`。
- **不做**：不把六角色无差别换成 LLM；不引入向量数据库/reranker；不重做 UX-7 页面；不部署公网（REQ-003）；生产 Neon 事务仍未验证（DEBT-017）。
- **DEBT-021**：资产包导出/导入思想卡键名不一致，留 P10.1 与思想关系网络一并修复并补断言。
