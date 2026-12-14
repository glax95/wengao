# P15 迭代交付报告：智能思想回顾与个性化成长反馈

> 版本：P15（P15.0–P15.6 全阶段）　日期：2026-12-14
> 需求来源：`wengao-p13.8-p15-iteration-requirements.md` 第四部分（§23–§30）
> 配套文档：`docs/P15-DESIGN-REVIEW.md`（只读现状复核）、`docs/P15-QUALITY-EVALUATION.md`（质量评测与人工抽样边界）

---

## 1. 结论先行

P15 全阶段完成。按需求纪律先做 P15.0 只读复核（`docs/P15-DESIGN-REVIEW.md`），确认可复用资产后才动业务代码。本轮**无任何视觉、导航、工作台布局或装饰性 UI 改动**。

关键决策：**复用而非重建**。P10 的思想关系表已覆盖需求 §25.2 的全部关系类型且带作者确认事件凭据；P12 已有「回顾→选题→P11 写作任务」链路；P14 的 `invokeModel` + Zod + 来源白名单 + 质量门禁 + 有限重试范式直接复用。P15 只新增 7 张表（0031–0032 两个纯追加迁移），未改写任何已锁定迁移。

- 六套 P15 回归 **61 PASS / 0 FAIL**，P13.8 八套 73 PASS，P14 七套 73 PASS，标准检查 43 PASS / 0 FAIL / 1 既有 WARN。
- 真实生产服务 HTTP 抽验 **10 PASS / 0 FAIL**，覆盖 9 个 P15 API 路由（11 个端点文件）。
- 门禁：typecheck 0 error / lint 0 warning / build 成功。
- 真实样本评测边界见 §6：评测样本为构造的授权脱敏样本，**未使用真实用户数据，也不冒充人工主观验收**。

---

## 2. 逐阶段交付

### P15.0 现状复核（只读）
产出 `docs/P15-DESIGN-REVIEW.md`。关键发现：

1. P10 `idea_relations` 已覆盖全部关系类型，`status=pending/active/rejected` + `confirmation_event_id` 构成完整「AI 建议 ≠ 作者确认」机制，P15.2 直接复用；
2. P12 `createTopic` 的 `sourceType=user_prompted` + `dedupeKey` 已是幂等选题入口，P12→P11 任务派生链路可直连；
3. P14 `coach-generation.ts` 提供可复用的真实模型调用、来源白名单、忠实度门禁与成本审计；
4. P13.8 已有 `payloadHash` / source fingerprint 范式可用于回顾版本缓存；
5. 已有 `lib/agent/retrospective.ts` 是单作品回顾，与 P15 的跨期思想回顾边界不同，不冲突。

**本阶段未改任何业务代码。**

### P15.1 智能思想回顾
- 新增迁移 0031：`thought_reviews` / `thought_insights` / `insight_feedback_events`，含 `source_fingerprint`、版本号、作者状态（认可/纠正/拒绝）、原文快照与 `dedupe_key`。
- `lib/p15/evidence.ts`：来源引用校验基座——五类来源（daily_entry / idea_card / topic / writing_output / knowledge_source）逐条校验 owner 归属、对象存在性与软删除状态；不合法引用直接丢弃，不进洞察。
- `lib/p15/insight-types.ts` + `rule-review.ts`：规则型基础回顾，零模型成本，产出六维洞察草稿（关注 / 新观点 / 关联 / 冲突 / 待探索问题 / 创作机会），每条带真实来源 id 与逐字摘录；中文 2-gram + ASCII 词共现聚类，未达证据门槛的一律低置信或标假设。
- `lib/p15/insight-generation.ts`：可选 AI 深度回顾——Zod 结构化输出、不可信数据分层标记 + Prompt 注入防护、摘录逐字忠实度门禁、人格/心理/智力/总分等定性措辞硬拦截、有限重试；失败如实报错，不把规则结果冒充模型成功。
- `lib/p15/review-service.ts` + `lib/repo/thought-reviews.ts`：来源指纹缓存、同指纹复用旧版本、新来源生成新版本且旧版本可读；原始记录只读，洞察绝不回写。
- API：`/api/p15/review`、`/api/p15/insights/[id]/sources`、`/api/p15/insights/[id]/feedback`。`check:p15-1-review` 13 PASS。

**过程中修复的真实缺陷**：`loadReviewSources` 的 `Math.max(2, ...)` 让未指定 entryTypes 时也执行类型筛选，全部记录被过滤；已改为按实际筛选长度判断。测试中发现中文长串未产生共现 token，补 2-gram 窗口后主题题名为真实高频词（「协作」「流程」），非噪声。

### P15.2 思想关系与变化追踪
- `lib/repo/thought-evolution.ts` + 迁移 0032 的 `thought_evolution_events`：观点演变时间线，逐条记录前后原文、时间、来源 id，不依赖项目。
- `lib/p15/relation-service.ts`：从 relation/conflict 洞察派生 P10 关系建议，`source=ai → status=pending`；**语义相似只给 `related_to`，不得自动升级为 `supports/refutes`**；作者显式指定强关系时仍需真实确认事件 id。
- 确认走 `confirmation-events.ts` 的真实消息事件凭据，伪造事件 id 被拒；排除必须填写原因。
- API：`/api/p15/relations`、`/api/p15/evolution`。`check:p15-2-relations` 11 PASS。

### P15.3 记录到选题智能转化
- `lib/repo/topic-candidates.ts` + `p15_topic_candidates`：候选是派生数据，作者确认前不产生 Topic。
- `lib/p15/topic-service.ts`：作者点「保存为选题」后调 P12 `createTopic(sourceType='user_prompted')`，再补形态/目的/渠道建议与证据缺口；重复确认幂等，同一候选不重复建 Topic；可直接复用 P12→P11 `deriveTaskFromTopic` 创建写作任务。
- API：`/api/p15/topic-candidates`、`/api/p15/topic-candidates/[id]/confirm`。`check:p15-3-topics` 10 PASS。

### P15.4 个性化成长反馈
- `lib/p15/growth.ts`：基于真实统计的可观察维度（主题广度 / 表达具体度 / 论据使用 / 边界意识 / 记录到作品 / 作者反馈），前后期给具体例子对比，**不给总分、不推断人格、心理或智力、不按记录数量判成长**；每个维度标注来源种类（system/ai/owner_confirmed/reader/platform）。
- `lib/repo/growth-reports.ts` + `growth_reports`：指纹缓存，作者可隐藏维度且隐藏状态持久化。
- API：`/api/p15/growth`、`/api/p15/growth/[id]/dimensions/[key]/hide`。`check:p15-4-growth` 9 PASS。

### P15.5 异步任务
- `lib/p15/jobs.ts` + `p15_jobs`：状态机 pending → running → done / failed / cancelled；租约超时回收僵尸任务、重领取 attempts 自增并有上限、取消请求优先于完成；所有入口 owner 校验。
- API：`/api/p15/jobs`、`/api/p15/jobs/[id]`。`check:p15-5-jobs` 7 PASS。

**过程中修复**：`db.execute` 在本工程的参数绑定方式与原生 SQL 不同，改为 drizzle `sql` 表达式 + 关系型 API，避免参数错位。

### P15.6 质量评测
- `check:p15-6-eval` 11 PASS：需求 §30.2 十类场景的构造脱敏样本，客观判据验证来源准确率、摘录逐字准确率、忠实度、重复率、虚构事实率、错误冲突识别。
- 真实生产服务 HTTP 抽验 10 PASS：无 cookie 新访客空数据无泄露、回顾生成/列表、来源、反馈、跨 owner 隔离 404、成长反馈、候选→Topic、任务取消、关系端点鉴权。
- 报告：`docs/P15-QUALITY-EVALUATION.md`。

**过程中修复的真实缺陷**：跨 owner 项目查询 `listRelationViews` 抛错未被捕获，返回 500；已改为 400 明确错误，既不泄露他人项目也不暴露内部异常。

---

## 3. 门禁与回归证据

| 项目 | 结果 |
|---|---|
| `npm run typecheck` | 0 error |
| `npm run lint` | 0 warning / 0 error |
| `npm run check` | 43 PASS / 0 FAIL / 1 既有 WARN（组件体积，非本轮引入） |
| `npm run build` | 成功；9 个 P15 API 路由全部编译 |
| P15 六套（1/2/3/4/5/6） | 13 + 11 + 10 + 9 + 7 + 11 = **61 PASS / 0 FAIL** |
| P13.8 八套 | 73 PASS / 0 FAIL |
| P14 七套 | 73 PASS / 0 FAIL |
| P15 真实 HTTP 抽验 | 10 PASS / 0 FAIL |

---

## 4. 完成标准对照（§30.3）

| 标准 | 证据 | 结论 |
|---|---|---|
| 每项洞察有明确来源或明确标记为假设 | `verifyEvidence` + `isHypothesis` + 逐字摘录门禁 | 达成 |
| 洞察不能直接覆盖原始记录 | 原始记录只读，回顾另表存储 | 达成 |
| 作者能够逐条确认、纠正或拒绝 | `insight_feedback_events` + feedback API | 达成 |
| 观点关系不自动升级为作者确认 | P10 `pending` + 真实事件凭据确认 | 达成 |
| 选题转化接入现有 P12 | `createTopic(user_prompted)` + 幂等回填 | 达成 |
| 写作任务转化接入现有 P11 | 复用 `deriveTaskFromTopic` | 达成 |
| 数据权限和删除策略通过测试 | 跨 owner 404、软删除来源过滤、HTTP 抽验 | 达成 |
| 有真实样本评测报告 | `docs/P15-QUALITY-EVALUATION.md`（如实标注为构造脱敏样本） | 部分达成，见 §6 |
| 输出 `docs/P15-ITERATION-REPORT.md` | 本文件 | 达成 |

---

## 5. 本轮改动文件

- 迁移：`db/migrations/0031_p15_insights.sql`、`0032_p15_evolution_growth.sql`（追加登记至 `scripts/p13-migrate.mjs`）
- 类型：`lib/db/schema.ts` 追加 7 张表与类型导出
- 核心：`lib/p15/{evidence,insight-types,rule-review,insight-generation,review-service,relation-service,topic-service,growth,jobs}.ts`
- 仓储：`lib/repo/{thought-reviews,thought-evolution,topic-candidates,growth-reports}.ts`
- API：`app/api/p15/**` 共 11 个路由文件
- 测试：`scripts/check-p15-{1-review,2-relations,3-topics,4-growth,5-jobs,6-eval,http}.mjs`
- 文档：`docs/P15-DESIGN-REVIEW.md`、`docs/P15-QUALITY-EVALUATION.md`、本报告

---

## 6. 遗留与边界

| 编号 | 内容 | 状态 |
|---|---|---|
| P15-N1 | 需求 §30.2 要求作者/人工审阅真实授权样本；本轮样本为构造脱敏数据，未使用真实用户数据，未冒充人工主观验收 | 待外部条件 |
| DEBT-029 | 两周真实用户验证属外部条件，未执行（用户已明确拍板启动 P15，按指令推进） | 阻塞外部条件 |
| P14-N1 | 独立第三方真人复核未做（P14 遗留） | 待处理 |
| DEBT-024 | P12 AI 选题打磨仍为确定性实现，未接真实模型 | 既有 |
| DEBT-026 | P13.3/P13.4 整理与周回顾仍为确定性实现 | 既有 |

**P15 达到需求 §30.3 的九项完成标准（其中「真实样本评测报告」按 §6 边界部分达成）。**
