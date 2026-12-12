# P13 持续记录与写作习惯系统 · 迭代报告（问稿）

> 依据 `requirements/wengao-p13-daily-recording-and-writing-habit-requirements.md`（用户提供需求真源）。
> 现状复核：`docs/P13-0-DOMAIN-REVIEW.md`；用户已按推荐拍板六项决策（DEC-TZ / DEC-ENTRY-DEL / DEC-CARRY / DEC-REVIEW-MODEL / DEC-REMINDER / DEC-PROFILE-VER）。
> 本轮仍为本地版（REQ-003），不部署公网、不连生产库。三条不变纪律保持：无依据不落库、不给总分、核心规则作者签字。
> 报告日期：2026-12-12；工作仓库 HEAD：P13.7 收尾提交（P12 基线 `4dd0818`）。

## 0. 证据口径（先说清哪些算验证过）

| 分类 | 含义 | 本轮对应内容 |
| --- | --- | --- |
| 已验证 | 真库回归 / 真实 HTTP 端到端跑过且有断言 | P13.1–P13.7 全部纯函数与真库回归；15 个核心场景 HTTP E2E；作者包 v1→v2 往返 |
| 确定性验证 | 不调模型、按真实数据与规则算出结果 | 轻量整理三态、周回顾要点、继续写作优先级、轻提示到点判断 |
| 需外部凭证 | 需真实模型 Key 才能证明输出质量 | P13 模型提案分支按拍板本轮不接，见 §8 |
| 未验证 / 未实现 | 明确边界或需真人参与 | 真人主观评测、公网部署、生产 Neon 事务、邮件/短信/Push 提醒 |

## 1. P13.0 领域模型审查结论与最终边界

- **Daily Entry 是独立实体**，不是 Topic、Idea Card 或 Writing Task 的别名。它承载作者原话，原文 `raw_input` 永久不可覆盖；`current_text` 才是可编辑的当前正文，每次编辑留 `daily_entry_edits` 快照。
- **记录与写作分开**：`entry_created` 与 `writing_progress` 是独立活动事件；记录日按 DISTINCT 本地日期统计，写作推进日单独统计。**无 streak / missed / 连续中断 / 排行榜字段或文案**。
- **时区口径**：`user_settings.timezone` 存 owner 级 IANA 时区；`local_date` 在保存时计算并永久保留，之后改时区不改写历史日期；UTC 跨午夜、DST 跳变/重复均按 `Intl.DateTimeFormat` 实测（回归脚本有固定断言）。
- **软删除**（DEC-ENTRY-DEL）：删除 Daily Entry 只写 `deleted_at`；关联的 Topic / Idea Card / Writing Task / 作品不被删除，引用通过导入报告与保留快照处理，不留悬空引用。
- **模型边界**（DEC-REVIEW-MODEL）：整理与周回顾本轮均为确定性实现，`source_kind` 恒为 `deterministic`；界面用「归纳 / 原文 / 未确认推断」标签如实区分，不冒充 AI。
- **提醒边界**（DEC-REMINDER）：只做应用内轻提示，默认关闭；不接邮件、短信、浏览器 Push，不因首次引导默认订阅。
- **作者包版本**（DEC-PROFILE-VER）：格式名保持 `wengao-owner-profile-v1`，版本 v1→v2；缺节按空，v1 旧包可导入，高版本拒绝。

**与 P12 Topic 的最终边界**：每日一笔是 everyday capture，默认不建选题、不开写作任务；只有作者在周回顾中主动点「保存到选题库」，或自行建立显式关联，才产生跨实体关系。AI 推断最多是 `unconfirmed` 候选，不自动变成作者观点。

## 2. 数据库变更与迁移方式

| 迁移 | 内容 | 回滚 |
| --- | --- | --- |
| `0023_p13_daily.sql` | `user_settings`（时区/提醒开关/时间/暂停）、`daily_entries`、`daily_entry_edits`、`daily_entry_relations`、`habit_activities`、`daily_entry_ai_runs`、`weekly_reviews` | 按逆序 DROP 新表；无既有表外键引用 |
| `0024_p13_reminders.sql` | `user_settings.reminder_channel`（显式渠道授权）、`daily_reminder_shows`（owner + 本地自然日唯一） | `DROP COLUMN` / `DROP TABLE` |

均为**追加式**迁移，`scripts/p13-migrate.mjs` 逐版本事务应用并锁定 checksum；0001–0022 未改写。迁移前真实库备份：`backups/wengao-20261212-170000.json`（70 表 / 7219 行，SHA-256 `647eedd30b023c90a9bb4b7444e9bdab8fcf5b35690ffd78451b597442f5c718`）。全库 backup/restore 自动覆盖新表，无需改脚本。

## 3. 新增页面、组件、API、Repository、任务与事件清单

| 层 | 新增内容 |
| --- | --- |
| 页面 | `/journal`（记录 + 日历 + 习惯统计）、`/journal/[id]`（原文/当前正文/编辑历史/关联）、`/journal/weekly`（周回顾）、`/tasks`（全部未完成写作任务） |
| 首页改造 | 「今天，留下一笔」「接着上次写」「应用内轻提示」三个轻量区；未做仪表盘化改造 |
| 组件 | `DailyCapture`（本地草稿 + requestKey）、`JournalCalendar`、`JournalList`、`JournalDetailPanel`、`WeeklyReviewPanel`、`ContinueWritingPanel`、`ReminderNudge`、`ReminderSettingsPanel` |
| API | `/api/daily-entries`（GET/POST）、`/api/daily-entries/[id]`（GET/PATCH/DELETE）、`/api/daily-entries/[id]/relations`、`/api/daily-entries/[id]/coach`、`/api/habits`、`/api/weekly-reviews`、`/api/weekly-reviews/[id]/save-topic`、`/api/writing-carry`、`/api/reminders/nudge`、`/api/reminders/settings` |
| Repository | `daily-entries`、`daily-entry-relations`、`daily-coach`、`habits`、`weekly-reviews`、`writing-carry`、`reminders`；`output-blocks` 增 `previousBlockHash`；`owner-profile-package` 扩到 v2 |
| 纯函数 | `lib/p13/{date,shared,coach,weekly,carry,reminder}.ts`：日期/时区、三态整理、周回顾、接力优先级、提醒策略 |
| 事件 | `entry_created`（真正新增记录）、`writing_progress`（作者手写正文哈希变化并成功保存）、`weekly_review_completed`（非 insufficient 的回顾生成） |

**不产生事件的情况**：打开页面、切换标签、本地草稿、未保存编辑、AI 块写入与确认、查看旧回顾、读取接力快照。

## 4. 阶段完成情况

| 阶段 | 交付 | 验证 |
| --- | --- | --- |
| P13.0 | 只读复核报告、六项拍板、迁移/回滚/测试清单 | 报告落盘 `73553f4`，先报告后编码 |
| P13.1 | 每日一笔、原文保护、幂等、本地草稿、补录、显式关联 | `check:p13-daily` 2 PASS；真库幂等/隔离/软删 |
| P13.2 | 活动事件、记录日与写作日分开、温和反馈 | `check:p13-habits` 1 PASS；无惩罚字段 |
| P13.3 | 确定性整理、三态分离、来源摘录、拒总分 | `check:p13-coach` 2 PASS；原文不变、零模型费用 |
| P13.4 | 周回顾、来源可展开、空周不编造、潜力入 P12 | `check:p13-weekly` 2 PASS；来源重映射与幂等 |
| P13.5 | 首页继续写作、单一最小下一步、真实写作进展记账 | `check:p13-carry` 2 PASS；打开/AI 不记账 |
| P13.6 | 默认关闭的应用内轻提示、显式渠道授权、暂停/关闭 | `check:p13-reminders` 2 PASS；每日一次与本地时区 |
| P13.7 | 作者包 v2 日记往返、15 场景 E2E、全量门禁与交付 | `check:p13-export` 4 PASS；`check:p13-e2e` 14 组覆盖 15 场景全过 |

## 5. 15 个核心场景验证结果

| # | 场景 | 结果 |
| --- | --- | --- |
| 1 | 一句话、不选分类，立即保存 | PASS：201，类型为空 |
| 2 | 同日多笔，日历只亮一天 | PASS：日历当日计数 ≥2、日期键只有 1 个 |
| 3 | 断网重试不重复 | PASS：同 requestKey 两次返回同一 id |
| 4 | 间隔后回来无断签惩罚 | PASS：统计无 streak/missed，首页无惩罚文案 |
| 5 | 补录过去日期 | PASS：`local_date` 为补录日，`backfilled=true`，创建时刻仍为真实 UTC |
| 6 | 编辑旧记录不新增记录日 | PASS：原文不变、记录天数不变、编辑历史可读 |
| 7 | 关联 Topic 后解除 | PASS：只删关联行，记录与选题仍在 |
| 8 | 整理失败原文仍可查看编辑 | PASS：非法接受被拒、原文逐字可读 |
| 9 | 思想候选可确认/拒绝，来源完整 | PASS：建议 basis 为 direct/derived/unconfirmed 且有来源摘录 |
| 10 | 空周不编造总结 | PASS：`insufficient=true`、要点为空 |
| 11 | 潜力要点保存到 P12 | PASS：新选题 `inbox`，sourceRefs 指向 Daily Entry，无写作任务 |
| 12 | 首页继续写作指向正确任务 | PASS：接力 candidate 为刚保存正文的任务，动作来源为 output_block |
| 13 | 仅打开不计写作进展 | PASS：读取页面/接力前后活动数不变；保存哈希变化后才更新 |
| 14 | 时区/夏令时/跨午夜 | PASS：洛杉矶 DST 边界、上海跨午夜、周一为周界 |
| 15 | 删除记录后的关联与导出 | PASS：软删原文仍在导出中，选题仍在，关联对象不被误删 |

`check:p13-e2e` 输出 14 行 PASS，因为场景 8 与 9 合并为一条检查；覆盖上表 15 项。所有本次创建的记录、选题、任务、活动、回顾均按 ID 精确清理。

## 6. 十类自动化测试

| # | 测试类型 | 脚本 |
| --- | --- | --- |
| 1 | Daily Entry Repository 单元/集成 | `check:p13-daily` |
| 2 | 保存请求幂等 | `check:p13-daily` / `check:p13-e2e` 场景 3 |
| 3 | 归属与跨用户隔离 | `check:p13-daily` / `check:p13-carry` / `check:p13-reminders` |
| 4 | 日期/时区/补录/DST | `check:p13-daily` / `check:p13-e2e` 场景 14 |
| 5 | Topic/Idea/Writing Task 关联与解除 | `check:p13-daily` / `check:p13-e2e` 场景 7 |
| 6 | 原文与 AI 派生隔离 | `check:p13-coach` / `check:p13-e2e` 场景 8/9 |
| 7 | 活动统计去重 | `check:p13-habits` / `check:p13-carry` |
| 8 | 周回顾来源追溯 | `check:p13-weekly` |
| 9 | 写作进展事件准确性 | `check:p13-carry` / `check:p13-e2e` 场景 13 |
| 10 | 删除、导出、恢复往返 | `check:p13-export` / `check:p13-e2e` 场景 15 |

另有 `check:p13-reminders`（提醒策略）与 `check:p13-e2e`（真实 HTTP 15 场景）作为横向覆盖。

## 7. 与 P10/P11/P12 的集成证据

- **P12**：周回顾潜力要点经作者确认后调用 P12 `createTopic()`，`source_type='personal_knowledge'`，`source_refs` 写 `{kind:'daily_entry', id, reviewId}`；E2E 场景 11 核对了真实写入且不建 Writing Task。
- **P11**：写作接力读取 `writing_outputs` + `output_blocks` 当前版本，`validateFormBlocks` 参与最小动作推导；正文保存复用 `addOutputBlock` 的版本与 SHA-256 机制。`check:p13-carry` 与 `check:p11-assets` 均通过。
- **P10**：显式关联支持 `idea_card` / `knowledge_source` 端点并做同 owner 校验；作者包导出段落不含任何密钥表，P10 资产包回归无退化。
- **真实调用链证据**：E2E 走的是 `/api/*` HTTP + 签名 cookie 会话；每个断言都读取真库或 API 返回结果，不用伪造 fixture 冒充用户数据。

## 8. 模型调用、成本与失败情况（如实标记）

| 项 | 本轮情况 |
| --- | --- |
| 模型调用次数 | P13 业务链路中为 **0**；保存、整理、周回顾、接力、提醒均不调模型 |
| 模型名称 | 无（未调用，故无模型名可登记） |
| Token 消耗 | 0 |
| 失败与降级 | 无模型失败；按 DEC-REVIEW-MODEL 保持确定性路径，界面不冒充 AI |
| 真模型质量证据 | **未验证**。接真实模型需外部凭证 + 统一 `invokeModel` 配额/审计 + 模型评测，已登记 DEBT-026 |

## 9. 门禁与质量结果

| 检查 | 结果 |
| --- | --- |
| `npm run typecheck` | 0 error |
| `npm run lint` | 0 warning / 0 error |
| `npm run check` | 43 PASS / 0 FAIL / 1 WARN（既有组件体积债 DEBT-001 系列） |
| `NODE_OPTIONS= npm run build` | 成功；新增 `/tasks`、`/api/writing-carry`、`/api/reminders/*` 等路由 |
| P13 八套回归 | daily 2 / habits 1 / coach 2 / weekly 2 / carry 2 / reminders 2 / export 4 / e2e 14 组，全过 |
| 既有回归 | P11 作者包 8、P11 资产包 15、P8 资产包 7、P12 topics 4、P12 E2E 7，全过 |

## 10. 尚未完成、技术债与下一阶段建议

- **DEBT-018** 真人评测：**未做**。是否有记录习惯、提醒是否温和、接力是否真正减少回头寻找成本，需真实作者参与。
- **REQ-002** 公网部署、**DEBT-017** 生产 Neon 事务：本轮仍为本地版，不宣称线上证据。
- **DEBT-024 / DEBT-026**：P12 与 P13 的 AI 真实模型分支均未接；确定性路径可追溯但不等于模型质量已验证。
- **DEBT-025**：P12 引导状态仍在 localStorage，不跨设备同步；不影响 P13 功能。
- **提醒边界**：应用内轻提示必须打开问稿才会看到，不是系统级通知；按拍板未开发邮件/短信/Push。
- **作者包导入边界**：日记相关关联/活动只重建目标对象确实存在的部分，其余逐条写报告；不伪造不存在的项目对象或作者确认态。
- **下一阶段建议**：①找 3–5 位真实作者做两周习惯链路试用，建立首次保存率、7 日回访、记录→选题转化等真实基线（不向用户展示排行榜）；②再决定是否接真实模型并做配对评测；③公网部署前完成生产 Neon 事务与备份恢复演练。

**完成状态以代码与测试为准；"代码已写"不等于"功能已验证"。** 本轮所有标为 PASS 的项都有对应脚本断言或真库/HTTP 证据。
