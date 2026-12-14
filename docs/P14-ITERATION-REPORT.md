# P14 迭代交付报告：主编意图理解与思想教练升级

> 版本：P14（P14.0–P14.7 全阶段）　日期：2026-12-14
> 需求来源：`wengao-p13.8-p15-iteration-requirements.md` 第三部分（§15–§22）
> 配套文档：`docs/P14.0-REVIEW.md`（只读复核）、`docs/P14-COACH-QUALITY-EVALUATION.md`（质量评测）

---

## 1. 结论先行

P14 全阶段完成。按需求纪律「先只读复核、后改代码」执行：P14.0 先落盘 10 问复核报告，确认真实缺陷后才动业务代码。本轮**不含任何视觉、导航、工作台布局或装饰性 UI 改动**，全部工作集中在对话理解、Agent 路由、采访状态机与思想教练质量。

- 新增 4 个纯追加迁移（0027–0030），未改写任何已锁定迁移。
- 新增 7 套 P14 回归共 **73 项断言全过**；P13.8 八套 73 项、核心既有 16 套全绿。
- 真实模型（自备 Key，`deepseek-chat`）采集 4 组 8 问样本，按 8 维度逐条审阅 64/64 通过；换问 4/4 切换缺口，零同角度重复。
- 门禁：typecheck 0 error / lint 0 warning / check 43 PASS·0 FAIL·1 既有 WARN / build 成功。
- 已知边界见 §7，其中独立真人复核（P14-N1）为对外宣称质量前的必要补充。

---

## 2. 逐阶段交付

### P14.0 主编意图与教练现状复核（只读）
产出 `docs/P14.0-REVIEW.md`，回答需求 §15.1 的 10 个问题，附 7 条真实意图探针与短回答资产污染复现。关键发现：

1. L1+ 默认每条非纯确认消息都落 idea_cards，控制指令被误当素材；
2. 意图识别在提取之前但是单标签，未命中一律 capture；
3. 无法区分纯指令 / 纯内容 / 混合，无 textSpan；
4. WritingContext 被教练真实消费，但 capture 阶段清空素材与结构，且缺采访状态；
5. Handler 收到的是裁剪后的摘要而非完整历史；
6. 只有问题去重键与旧 interviews，无 session 状态机；
7. 模型只做问题润色，语义采访由模板主导；
8. 「换个问题」等 6 条真实表达实测全部落到 capture；
9. 短回答“对”会把上一句 **AI 提问原文**写成作者确认卡，污染 corePoints；
10. 无暂停/恢复，采访状态只在 React state。

**本阶段未改任何业务代码。**

### P14.1 主编意图理解与消息分流（P0）
- 新增 `lib/agent/message-intents.ts`：确定性多意图分类器，8 类意图 + 8 种白名单 controlAction，输出 `primaryIntent / legacyIntent / textSpan / contentText / controlAction / shouldCreateIdeaCandidate`。明确控制指令先判，不交给模型猜测；混合消息只把内容片段送进素材提取。
- 新增 `message_intents` 审计表（0027）与 `lib/repo/message-intents.ts`：派生分类结果关联原始 message id，可丢弃可重建，原始消息永不变。
- 编排层改为「先分类、再路由」；短回答“对”与纯控制指令零素材卡，**修复 P14.0 的 AI 问句污染作者资产缺陷**；素材卡 `sourceRef` 由字面量 `'chat'` 改为真实 message id。
- `check:p14-1-intent`：16 PASS / 0 FAIL。

### P14.2 素材积累模式与采访状态机（P0）
- 新增 `interview_sessions` / `interview_questions`（0028）：五态 idle/active/paused/completed/cancelled、版本 CAS、同 scope 部分唯一 active 索引；逐题 asked/answered/skipped + gap/direction/evidenceRefs + 来源 message id。
- 新增 `lib/repo/interview-sessions.ts`（全部入口 owner+project 校验，topic/writing_task scope 再校验对象归属）、`lib/agent/interview-questions.ts`（确定性规则候选，每条带可验证来源 id）、`lib/agent/interview-control.ts`（控制动作执行）、`app/api/interviews/session/route.ts`。
- 聊天框内的开始 / 换问 / 指定角度 / 暂停 / 恢复 / 结束 / 总结全部由分类结果驱动，不再依赖 `InterviewPanel` 的 React state；混合消息内容成卡、Handler 追问静默登记进同一 session。
- `check:p14-2-session`：10 PASS / 0 FAIL。

### P14.3 上下文组织（P0）
- `WritingContext` 新增持久化采访视图（session 状态、逐题状态、gap、direction、contextHash）、Topic 视图（P12 证据缺口）、WritingTask 画像视图（P11 形态/目的/渠道/受众）、章节正文片段与合并素材缺口；`contextMeta` 记录 6000 token 预算与近似用量，每次截断写入 `omitted`。
- `capture` 阶段不再清空 materials/structure/retrieval——教练可见作者已提供素材与章节正文。
- 递归 `canonicalize/contextHash` 覆盖新字段：采访状态实质变化改变哈希、无变化保持稳定。来源引用真库校验属于当前 owner。
- `check:p14-3-context`：7 PASS / 0 FAIL。

### P14.4 思想教练素材采访升级（P0）
- 新增 `lib/agent/coach-generation.ts`：真实模型生成结构化采访问题（Zod 校验 + 服务端来源白名单 + 质量门禁 + 有限重试），失败如实承认，**绝不把模板伪装成模型成功**。
- Prompt 分层标记作者原话 / 已确认资产 / 未确认候选 / AI 摘要 / 外部资料；外部资料经 `wrapUntrustedData` 包裹，指令性文字不作为系统指令。
- 复用统一 `invokeModel` 链（配额、审计、CAS），不另起调用链。
- `check:p14-4-coach`：8 PASS / 0 FAIL。

### P14.5 采访回答与素材候选处理（P1）
- 新增 `interview_material_candidates`（0029）与 `lib/repo/interview-candidates.ts`、`app/api/interviews/candidates/route.ts`：回答先入候选池，保留来源 message / question / session / offset / 提取版本；候选不是思想资产，作者确认后才转 confirmed 卡。
- 编排层按意图门控落库：纯控制/任务指令零资产；采访实质回答进候选池；混合消息只提内容片段。
- `check:p14-5-candidates`：6 PASS / 0 FAIL。

### P14.6 真实模型、成本与安全（P1）
- 新增 `interview_turn_results`（0030）与 `lib/repo/interview-turns.ts`：同 turnId 原样重放，不重复生成、不重复扣费；跨 owner / 跨项目 / 错配上下文一律拒绝。
- 单轮成本硬顶：输入 12000 字符、输出 512 token，实际用量写入审计 `params`；审计不泄漏 Key 与完整问题明文。
- 降级可见：`modelStatus = model | fallback | unconfigured`，降级原因明说给用户；失败轮次标 `turnStatus=failed`，不留 running 中间态；原始消息与问题历史不丢。
- `check:p14-6-turn-safety`：5 PASS / 0 FAIL；`check:p14-6-coach-live`：自备 Key 真实通道冒烟通过。

### P14.7 思想采访与主编质量评测（P0）
- `check:p14-7-eval`：21 场景 PASS / 0 FAIL，覆盖需求 §22.2 全部 16 类场景，含需求给定的固定核心案例。
- `check:p14-7-live-samples`：4 组真实模型样本采集；`docs/P14-COACH-QUALITY-EVALUATION.md` 按 §22.3 八维度逐条审阅 64/64 通过，样本原文全部保留可复核。
- **过程中发现并修复一个真实质量问题**：换问时模型连续 3 次被质量门禁拒绝（Prompt 示例把 `gapType` 写死成 `GAP_TYPES[0]` 导致模型照抄同一缺口），降级到规则兜底后又因只按 `questionKey` 去重而重复首问角度。修复三处：Prompt 示例改为从未覆盖缺口中取并显式列可选/禁用集合；规则兜底先排除已覆盖 `gapType`、全覆盖时返回 null 承认素材不足；有历史时最多 3 次有限重试且把门禁原因回灌 Prompt。修复后 4 组换问全部模型生成且缺口全部切换。

---

## 3. 迁移清单

| 版本 | 文件 | 内容 | 回滚 |
|---|---|---|---|
| 0027 | `0027_p14_message_intents.sql` | 消息意图审计表（派生） | DROP TABLE，不影响业务 |
| 0028 | `0028_p14_interview_sessions.sql` | 采访 session 与逐题状态 | DROP 两表，聊天记录与素材不受影响 |
| 0029 | `0029_p14_material_candidates.sql` | 采访素材候选池 | DROP TABLE，已确认资产不删 |
| 0030 | `0030_p14_turn_results.sql` | 轮次幂等结果缓存 | DROP TABLE，下一轮重新生成 |

全部为纯追加，未改写 0001–0026 任何已 checksum 锁定的迁移；`scripts/p13-migrate.mjs` 版本表已登记 0027–0030。迁移在含历史数据的本地库应用成功。

---

## 4. API 与主要文件变更

**新增 API**
- `POST/GET /api/interviews/session` — 采访状态机入口（开始/换问/暂停/恢复/结束/总结）
- `GET/POST /api/interviews/candidates` — 素材候选列表与处置

**新增核心模块**
- `lib/agent/{message-intents,interview-questions,interview-control,coach-generation}.ts`
- `lib/repo/{message-intents,interview-sessions,interview-candidates,interview-turns}.ts`

**改造核心模块**
- `lib/agent/{orchestrator,handlers,writing-context}.ts`、`app/api/chat/route.ts`、`lib/db/schema.ts`

---

## 5. 测试结果

| 类别 | 结果 |
|---|---|
| P14 新增回归 | 7 套 73 项全过（意图 16 / session 10 / context 7 / coach 8 / candidates 6 / turn-safety 5 / eval 21） |
| P13.8 回归 | 8 套 73 项全过（时区 9 / 幂等 10 / 关系 11 / 进展统计 7 / 回顾版本 13 / 提醒 8 / 浏览 9 / 性能 6） |
| 核心既有回归 | 16 套全过（pipeline、p6-2、p7、p8×4、p9-coach、p10、p11×2、p12-topics、p13×2、home、ux7-chat） |
| 真实模型 | coach-live 冒烟通过；4 组 8 问全部 model 生成、来源真实、零资产污染 |
| 门禁 | typecheck 0 / lint 0 / check 43 PASS·0 FAIL·1 既有 WARN / build 成功 |

测试过程中发现一处**测试夹具与新规则不匹配**（P14.6 第三轮仍让模拟模型返回首问的 gapType，被新门禁正确拒绝），已把夹具改为返回未覆盖缺口；这是夹具适配，不是产品缺陷。

---

## 6. 踩坑记录

1. **Prompt 示例锚定**：JSON 示例写死 `GAP_TYPES[0]` 会让模型照抄，换问永远落在同一缺口。示例必须动态取未覆盖类型，并显式列出禁用集合。
2. **两层去重口径不一致**：模型按 `gapType` 去重、规则兜底按 `questionKey` 去重，模型降级后规则会问回旧角度。统一为「先排除已覆盖 gapType」。
3. **有限重试要有上限且有反馈**：门禁拒绝原因不回灌 Prompt，重试只是重复同一错误；但重试也不能无限，本轮定为有历史时最多 3 次。
4. **测试夹具要跟规则一起演进**：安全测试里模拟模型的返回若违反新质量规则，会表现为「成功调用失败」，需区分产品缺陷与夹具过期。

---

## 7. 遗留与边界

| 编号 | 内容 | 状态 |
|---|---|---|
| P14-N1 | 独立第三方真人复核未做。当前为实施者按固定标准审阅，样本可复核；对外宣称质量前应补 1 名独立评审者 | 待处理 |
| P14-N2 | F2 换问 `gapType=mechanism` 但问句偏经历回忆，Prompt 对缺口类型与问句形式一致性的约束可收紧 | 待处理 |
| DEBT-033 | 真实模型样本仅 4 组 8 问，长期运行建议按周追加样本并保留评分台账 | 待处理 |
| DEBT-024 | P12 AI 选题打磨仍为确定性实现，未接真实模型 | 既有 |
| DEBT-026 | P13.3/P13.4 整理与周回顾仍为确定性实现 | 既有 |
| DEBT-029 | 「两周真实用户验证」属外部条件，未执行；按需求为 P15 前置阻塞 | 阻塞 |

---

## 8. 完成标准对照（§22.5）

| 标准 | 证据 | 结论 |
|---|---|---|
| 正确区分内容、任务、控制和纠正消息 | P14.1 分类 8 类意图 + 21 场景评测 | 达成 |
| 支持混合意图拆分 | textSpan + contentText，混合消息只提内容片段 | 达成 |
| 可开启/暂停/恢复/切换方向/结束采访 | P14.2 状态机 + session API，场景 07–11 | 达成 |
| 教练真实使用 WritingContext 与 InterviewContext | P14.3 上下文装配与哈希快照 | 达成 |
| 问题有来源、有素材目标、有重复检查 | 来源白名单 + gapType + 双层去重 | 达成 |
| 回答形成可追溯候选，不自动污染资产 | P14.5 候选池 + 场景 01/07/16 零资产 | 达成 |
| 真实模型调用、成本与失败处理通过测试 | P14.6 安全回归 + coach-live | 达成 |
| 固定真实案例 + 至少 20 个评测场景 | 21 场景 PASS；4 组真实样本 | 达成 |
| 输出两份文档 | `docs/P14-ITERATION-REPORT.md`、`docs/P14-COACH-QUALITY-EVALUATION.md` | 达成 |

**P14 达到需求 §22.5 完成标准。P15 的前置条件（P13.8 与 P14 均完成）已满足；但需求另列 DEBT-029 两周真人验证为 P15 前置阻塞，是否启动 P15 需用户拍板。**
