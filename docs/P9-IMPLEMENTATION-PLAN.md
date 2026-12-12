# P9 AI 思想写作能力升级实施方案（问稿）

> 依据用户提供的 `wengao-p8-p10-non-ux-iteration-requirements.md` 第二部分 §11–16。
> P9.0 只读摸底事实底座已回收（两路：角色/检索/门禁、数据/知识/DNA）。本文件是 L3 实施方案。
> 总纪律：不推倒重写、不用固定文本冒充模型、确定性逻辑优先、模型只做需要理解/推理/生成的角色、
> 三条不变纪律（无依据不落库 / 不给总分 / 核心规则作者签字）与作者原话不摘要不改写不变。

## 1. 工作区状态（P9.0）

- 分支 `main`，HEAD `442da3a`（P8 收尾），工作区干净；P8 全部提交，无未提交改动需保护。
- P8 已建立：turnId 全链路、配额原子占额、任务终态、幂等、删除完整性、版本 CAS、加密备份、密钥分离、归属约束、不可信内容边界、CI 门禁。
- P9 不重复 P8 任何改造；新增表全部走版本化迁移，自包含 `p8-migrate.mjs` 模式扩展为 `p9-migrate.mjs`，只应用自己的迁移，不动历史。

## 2. 需求 → 现状 → 改造面

| 项 | 需求要点 | 现状 | 改造面 |
|---|---|---|---|
| P9.1 思想教练 | 上下文驱动、一次一问、候选与作者确认分离、降级标记、避免重复 | `coach/engine.ts:pickInterviewQuestions` 固定题库按 tag 计数取题；`handleCapture` 纯确定性；无模型、无上下文引用、无候选/确认分离 | 新增候选问题表 + 模型生成候选（引用具体上下文）+ 作者确认落 idea_cards + 确定性降级标记 |
| P9.2 结构编辑 | 论证关系、每章指向来源、缺口提出、大纲仍先提议、结构化 JSON Schema 校验 | `handleOutline` 按 objectType 分组写 `outline_proposals`，无模型、无 Zod、无论证关系 | 新增论证结构输出 Schema（Zod）+ 模型提议 + 确定性校验 + 保留先提议后确认 |
| P9.3 混合检索 | chunk 元数据、BM25、可选 embedding、30 条评测集、来源/命中方式/相关度、支持-反驳-背景分类、API 源状态 | `research.ts` 中文 2-gram 关键词命中，无 chunk/无 BM25/无评测集/API 源只有 enabled | chunk 表 + BM25 纯 TS 实现 + 检索评测集 + 命中元数据 + API 源状态字段 |
| P9.4 起草质量 | 结构化任务说明、起草后六维检查、TRACE 与忠实度分评分、Prompt 版本记录 | `buildDraftPrompt` 从 WritingContext 拼文本，`parseDraft` 正则解析 TRACE，无任务说明结构、无六维检查、无 prompt 版本 | 结构化 draft task + 起草后确定性检查 + 模型辅助忠实度检查（可选）+ promptVersion 落 llm_calls |
| P9.5 批判编辑 | 确定性门禁 + 模型审查、意见定位句段、分类、作者接受/拒绝/暂缓 | `checkChapter` 十项确定性门禁、CoachMark.quote 是截取文本非 offset、无模型审查、无作者处置状态 | 审查意见表（句段定位 + 分类 + 作者处置）+ 模型审查路径 + 与门禁分开保存 |
| P9.6 角色调用与成本治理 | 按需调用、输入/输出 Schema、降级、成本统计 | 六角色定义含 minLevel/tools，`handleDraft` 唯一调模型，无角色 Schema、无成本聚合 | 角色 I/O Schema + 调用条件显式化 + llm_calls 加 promptVersion/costEstimate + 角色成本统计查询 |

## 3. 分阶段实施与验收

### P9.0 盘点（已完成）
两路只读探索 + 本方案；无业务改动、不执行迁移。

### P9.1 上下文驱动追问
- 新建 `db/migrations/0009_p9_coach.sql`：`coach_questions` 表（owner/project/候选问题/上下文引用/提出原因/source=user|ai/status=pending|confirmed|rejected|expired/createdAt）。
- `lib/coach/context-questions.ts`：纯函数从 WritingContext 识别模糊概念/未证明假设/逻辑跳跃/观点冲突/缺个人经验，产出候选问题（带引用上下文片段与原因），不编造经历。
- `handleCapture`：有模型配置时调模型生成 1 个最有价值问题（结构化输出，注入式 fetch 可测），无配置回退 `pickInterviewQuestions` 但 `degraded=true, degradeReason='rule-based question'`；候选不落 idea_cards，作者确认后才落。
- 作者确认走现有 `confirmIdeaAction` 扩展或新 action；避免重复：同 owner/project 近 N 轮已问过的问题不重复。
- 验收 `check:p9-coach`：固定样例引用具体上下文、作者否认后不再当确认、降级诚实标记、无重复问题。

### P9.2 论证结构编辑
- 新建 `lib/agent/outline-schema.ts`：论证结构 Zod Schema（章节 idx/title/claim/gap/argumentRole/sourceRefs/relationToPrev/gapNote；整篇主线 summary）。
- `handleOutline`：有模型配置时调模型生成结构化大纲提议（Zod safeParse，失败降级到确定性分组并标记），`outline_proposals` 增 argument 元数据（JSONB 列迁移）；每章 sourceRefs 至少一条来源思想对象，缺失标 `待补充` 不伪装作者观点。
- 反例/限制条件不被丢弃：校验时检查 counter 类卡是否进入某章 gap 或独立章。
- 验收 `check:p9-outline`：不同读者目标不同结构但不篡改核心观点、每章可查来源与论证目的、反例不丢、缺口明确、无来源章标待补充。

### P9.3 混合检索与评测
- 新建 `db/migrations/0010_p9_search.sql`：`knowledge_chunks`（sourceId/ownerId/projectId/序号/文本/contentHash/tokenCount/updatedAt）+ `knowledge_sources` 加 syncStatus/syncError/lastSyncedAt/sourceTime。
- `lib/agent/bm25.ts`：纯 TS BM25（不用新依赖），中文 2-gram 与英文词混合；`searchKnowledge` 增加 BM25 排序、命中方式（keyword|bm25|semantic|none）、相关度依据、支持/反驳/背景分类、来源时间；embedding 用可替换接口 `EmbeddingProvider`（默认 null，不绑定供应商）。
- 评测集 `scripts/data/p9-retrieval.json`（≥30 条中文查询 + 人工标注相关/反证/无关）+ `check:p9-retrieval`：以现有 2-gram 为基线，输出 Precision@K/Recall@K/MRR/来源引用准确率/反证召回率；要求混合检索在固定集上不低于基线且可测量提升，不达标不宣称升级。
- 验收 `check:p9-search`：结果可追溯、不相关资料不因关键词命中被当论据、API 源状态与 enabled 一致。

### P9.4 起草质量控制
- 新建 `db/migrations/0011_p9-draft.sql`：`draft_tasks`（owner/project/chapter/taskSpec jsonb/promptVersion/model/params/checkResults jsonb/status）+ `llm_calls` 加 promptVersion/costEstimate。
- `lib/agent/draft-spec.ts`：从 WritingContext 生成结构化写作任务说明（目标/核心观点/必保原话证据/可引来源/反例边界限制/禁止补充/篇幅偏好）。
- 起草后确定性六维检查 `lib/agent/draft-check.ts`（思想忠实度/来源覆盖/信息遗漏/事实风险/逻辑质量/表达质量），TRACE 与忠实度分别评分，不合并成总分；高风险事实标待确认不自动真实；模型辅助审查可选且 restrictive。
- 验收 `check:p9-draft`：20–30 个固定写作任务（作者输入/确认观点/必保项/禁止捏造项），prompt 变化后跑同一评测集记录各项指标；人类抽样项为外部阻塞不代填。

### P9.5 批判编辑
- 新建 `db/migrations/0012_p9-review.sql`：`review_comments`（owner/project/chapter/句段 offset+length+quote/category=fact|evidence|logic|expression|preference/source=rule|ai/acceptState=pending|accepted|rejected|deferred/rejectReason）。
- 模型审查路径 `handleReview` 有配置时调模型产出意见（结构化 + 定位句段），与 `checkChapter` 门禁结果分开存；作者处置 action（接受/拒绝/暂缓 + 拒绝原因）。
- 确定性门禁继续负责可复现规则；模型不得把偏好伪装成客观错误（system prompt 明确）。
- 验收 `check:p9-review`：同一文本重复审查稳定、意见定位到具体片段、模型意见与门禁分开、偏好与事实逻辑分开。

### P9.6 角色按需调用与成本治理
- `lib/agent/roles.ts` 每个角色补 I/O Schema 引用、调用条件、失败降级、成本预算字段（元数据，不改 minLevel 行为）。
- orchestrator 保持主编唯一默认对话对象，其他角色按 intent 触发；无关任务不触发额外 LLM 调用（用注入 fetch 计数验证）。
- `llm_calls` promptVersion/costEstimate 落库；`lib/repo/cost.ts` 按角色/时间聚合 token 与估算成本（无价格表时用 token 数 + provider/model 标注，不编造金额）。
- 验收 `check:p9-cost`：无关任务零额外调用、降级不伪造、成本统计可按角色查询。

### P9 收尾
- `docs/P9-ITERATION-REPORT.md`：完成情况、修改文件、评测集结果、遗留（真人评价/盲评）。
- 全量门禁：typecheck/lint/check/build + P8 九套 + P9 全部 + p7/research/polish/growth 无回归。

## 4. 不做边界

- 不把六角色全换成 LLM；确定性门禁、来源纪律、作者确认、配额/任务/幂等/删除/密钥保持 P8 现状。
- 不引入向量数据库、不绑定 embedding 供应商、不未经评测加 reranker。
- 不重做 UX-7 页面、不部署公网、不连生产库；真实模型评测仍走 `model-live.yml` 受控流水线。
- 人类抽样评价、真实作者盲评不代填、不冒充通过。

## 5. 回滚与风险

- 所有迁移纯追加、旧行 NULL/默认值，不清空不回填；失败 DROP 新表或 DROP COLUMN 即回滚。
- 模型路径全部有降级开关（无配置/额度不足/调用失败→确定性或诚实说明），不因模型不可用让主流程失败。
- 新增表加入 `project-lifecycle.ts` 的 PROJECT_SCOPED_TABLES 与资产包导出导入（含修复 DEBT-021）。
