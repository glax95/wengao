# P13.0 持续记录与写作习惯系统 · 现状复核与领域模型报告（问稿）

> 依据 `/Users/gaoxing/Downloads/wengao-p13-daily-recording-and-writing-habit-requirements.md`（用户提供的需求真源；交付打包时复制入 `requirements/`）。
> 复核基线：`main` HEAD `4dd0818`，P12 全阶段已落地（迁移 0018–0022）。
> 方法：三路严格只读探索（P12 快速记录与首页 / P10+P11 思想与写作 / 时区删除备份通知基础设施）+ 主会话定向补探 + 独立挑刺。
> **本阶段只读：未改任何代码、未动数据库。P13.0 审查通过前不开始大规模编码（需求 §3.3）。**

## 1. P12 快速记录与 Daily Entry 的边界判断

**结论：Daily Entry 必须新建独立实体，不能复用 Topic，也不能把日常记录塞进 Topic 用空字段模拟日记。**

代码事实：
- Topic 表 21 列（`lib/db/schema.ts:1581-1607`），`raw_input` 有 `btrim>0 且 ≤20000` 的 SQL CHECK（`db/migrations/0018_p12_topics.sql:34`），六状态机 `inbox/developing/selected/in_progress/paused/archived`（`lib/p12/topic-status.ts:6-13,41-48`），并强制 `topic_task_links` 派生作品与主任务关系（`lib/db/schema.ts:1619-1634`）。
- P12 快速记录入口 `POST /api/topics`（`app/api/topics/route.ts:18-25`）→ `createTopic(ownerId, raw)`（`lib/repo/topics.ts:109`），唯一必填是 rawInput，但**创建即进入选题状态流、带选题语义**。
- `TopicCapture` 组件：`components/features/TopicCapture.tsx:22-45`，单个 textarea + 保存，保存不调模型，失败保留输入；但**无客户端幂等键**（指纹服务端生成）、**无本地草稿持久化**（仅内存 state）。
- 全仓没有记录日历、按日期统计、streak 相关代码（`lib/repo/topics.ts:227-233` 仅按状态 count）。

边界判定（需求 §2.2 / §0.1）：
- Topic = "可能值得发展的创作主题/问题"，带有向作品演进的义务；Daily Entry = "当时记下了什么"，可以没有创作价值。
- 一条 Daily Entry 可关联 0..N 个 Topic/Idea/Task；多条 Entry 可共同支撑一个 Topic。**关联是显式动作，不是自动转化。**
- 不允许同一段原文同时存为 Daily Entry 和 Topic.raw_input 两份副本（需求 §2.2）：转化时以引用关系 + 来源快照连接，原文仍以 Daily Entry 为唯一权威，Topic 侧只留引用。
- P12 的 QuickCapture 保留为"选题捷径"，P13 新增独立的"今天留下一笔"入口；两者并列但语义清晰（一个进选题库，一个进日记），首页文案区分。

## 2. Daily Entry 是否需要独立实体及理由

**需要。** 理由：

1. **语义不同**：日记是原始观察/经历/疑问/阅读摘录/写作进展，不必然是选题（需求 §2.1、§1.2）。塞进 Topic 会污染选题状态流与去重统计。
2. **数据约束不同**：Daily Entry 需要时区、记录日期、补录标记、可选类型、幂等键、原文与派生分离——这些字段 Topic 都没有，也不该有。
3. **统计口径不同**：习惯统计按"记录日"（一个自然日多条只算一天），与 Topic 的"条目数/状态"完全不同（需求 §5.2、§2.4）。
4. **生命周期不同**：Daily Entry 删除不应级联删除 Topic/Idea/Task（需求 §11.3），独立实体才能定义清楚删除边界。
5. **复用而非复制**：Daily Entry 通过关联表连接 P10 Idea、P12 Topic、P11 Writing Task，不复制它们的业务能力——符合需求 §1.3.10、§15。

拟议实体：`daily_entries`（owner 级）+ `daily_entry_relations`（关联）+ `habit_activities`（活动事件）+ `daily_entry_ai_runs`（AI 整理运行，P13.3）+ `weekly_reviews`（周期回顾，P13.4）。全部追加式迁移，不改 0001–0022。

## 3. 关系图（Daily Entry / Topic / Idea / Writing Task / Knowledge Source）

```text
Owner（匿名会话 wg_author）
  │
  ├── Daily Entry（原文 + UTC 时间 + IANA 时区 + 记录日期 + 补录标记 + 可选类型）
  │     │  关联（daily_entry_relations，owner 校验两端，可解除不删对象）
  │     ├──→ Topic（P12）        ──派生──→ Writing Task（P11 writing_outputs）
  │     ├──→ Idea Card（P10，status pending/confirmed）
  │     ├──→ Writing Task / 作品（P11，作为素材来源或写作进展）
  │     ├──→ Knowledge Source / Source Fragment
  │     └──→ 其他 Daily Entry
  │
  ├── Asset Extraction Candidate（P10，一条候选只处置一次）──确认──→ Idea Card
  │       来源可指 Daily Entry（新增来源类型，经作者确认）
  │
  ├── Habit Activity（独立事件，不替代内容）
  │     entry_created / writing_progress / weekly_review_completed
  │
  ├── Daily Entry AI Run（P13.3，可选主动整理；原文/AI归纳/AI推断三态分离）
  │
  └── Weekly Review（P13.4，覆盖日期范围 + 来源要点 + 模型信息）
        └──潜在选题──作者确认──→ P12 Topic（带来源引用，不自动开题）

统计口径：记录日 = DISTINCT(记录日期)；写作推进日 = DISTINCT(writing_progress 事件的本地日期)；两者分开呈现。
```

关联建立/解除的统一纪律：两端 owner 必须一致（复用 `assertOwnsProject` `lib/repo/writing.ts:373`、`assertIdeasOwned` 调用处 `lib/repo/idea-relations.ts:85` 的模式）；解除关系只删关联行，不删两端对象（需求 §4.5、§6.4）。

## 4. 日常活动定义与统计口径

`habit_activities` 作为**独立事件表**，不替代原始内容（需求 §2.4）：

| 事件 | 触发条件 | 不计入的情况 |
| --- | --- | --- |
| `entry_created` | 新 Daily Entry 成功保存（含幂等去重后真正新增） | 编辑旧记录、本地草稿、打开页面、AI 后台操作 |
| `writing_progress` | 正文有真实内容变化并成功保存（复用 `addOutputBlock` 的 sha256 `contentHash` 判定，`lib/repo/output-blocks.ts:75,122`） | 打开项目、切换标签、未保存编辑、AI 自动执行 |
| `weekly_review_completed` | 周期回顾生成成功（只入活动历史，不替代每日记录目标） | 查看旧回顾、生成失败 |

统计规则（需求 §5）：
- 一天多条提示仅增加记录条数，**记录天数按 DISTINCT 本地日期计**。
- 中文案必须温和："今天已经留下一笔""今天没有记录也没关系，随时可以继续"；禁止断签/连续中断/未完成任务/排行榜文案。
- 首页指标全部来自真实关联：`已从记录发展出的选题` = 关联到 daily entry 的 topic 计数；`已由记录支持的作品` = 关联的任务/作品计数（需求 §5.4）。
- 时间口径见 §5。

## 5. 时区、补录、夏令时与日期边界方案

**代码事实**：全仓没有 `Intl.DateTimeFormat` / `toLocaleDateString` / IANA timezone 字段（`lib/llm/quota.ts:25-27` 按 UTC 取日）；schema 时间列统一 `timestamp(..., { withTimezone: true })`（`lib/db/schema.ts:33,59-62`）。**P13 必须新增时区方案，不能假设已有。**

方案（需求 §2.5、§5.2、§12.1 场景 5/14）：
1. 每条 Daily Entry 存三样：`created_at`（UTC，`withTimezone:true`）、`timezone_label`（创建时 IANA 标识，如 `America/Los_Angeles`）、`local_date`（创建时的本地自然日 `YYYY-MM-DD`）。
2. owner 有 `timezone` 设置（默认从浏览器 `Intl.DateTimeFormat().resolvedOptions().timeZone` 写入，可改）。**按 owner 当前时区计算"今天"，但历史记录的 `local_date` 一经写入永不随设置变化而迁移**（需求 §2.5"旅行/改时区不随机移动历史记录"）。
3. 补录：保存时接受可选 `local_date`；真实 `created_at` 始终是服务器 UTC now；`backfilled=true` 标记补录。补录日期计入该日记录（按用户指定日期归档），但与"今天写下"清晰区分。
4. 同一自然日多条只点亮日历一天（DISTINCT local_date）。
5. 夏令时/跨午夜边界用 `Intl.DateTimeFormat('en-CA', { timeZone, year:'numeric', month:'2-digit', day:'2-digit' })` 取本地日期，避免 `toISOString().slice(0,10)`（那是 UTC 日期，跨时区会错）。测试覆盖：DST 春季跳变/秋季重复小时、UTC+14 与 UTC-11 的午夜边界、旅行前后两条记录的 local_date 不变。
6. 活动事件同样带 `local_date` 与 `timezone_label`，口径与 Entry 一致。

**待拍板 DEC-TZ**：owner 时区存哪里——(A) 新增 owner 级 `user_settings.timezone`（推荐，与 REQ-001 跨设备账号兼容）/ (B) 每条 Entry 自带时区、首页从浏览器读。推荐 A，浏览器时区作为设置默认值来源。

## 6. 数据删除、资产导出、备份恢复影响

代码事实：
- 删除：`deleteProjectCascade`（`lib/repo/project-lifecycle.ts:117-265`）做 owner 校验 + 单事务真删；`archiveProject` 写 `archivedAt`（`:268-272`）；schema 另有 `deletedAt`（`lib/db/schema.ts:60`）。
- 资产包：项目包 `ASSET_VERSION=3`（`lib/asset-package/service.ts:62`）只含项目作用域；作者包 `OWNER_PROFILE_VERSION=1` 五节 `profile_meta/style_preferences/idea_relations/relation_endpoints/confirmation_event_refs`（`lib/asset-package/owner-profile.ts:18-28`），白名单校验 `:217`，唯一读写口 `lib/repo/owner-profile-package.ts:66-106`。
- 备份：`scripts/backup.mjs:41-48` 遍历 public 全部 BASE TABLE 全库备份，`scripts/restore.mjs:153` 全 TRUNCATE 后按外键序插入——**新表自动纳入，无需改备份脚本**。

方案：
- Daily Entry 是 owner 级资产，纳入**作者个人资料包**（升 `OWNER_PROFILE_VERSION=1→2`，格式名不变，新增 `daily_entries` / `daily_entry_relations` / `habit_activities` / `weekly_reviews` 节），含原文、时间、时区、类型、关联、AI 派生及来源状态（需求 §11.3）。项目资产包不夹带日记正文。
- 删除 Daily Entry：软删（`deleted_at`）以便恢复；删除前说明将删除哪些派生数据与关系（需求 §4.5）。**不删除**由该记录支持的独立 Idea Card / Topic / Task；若这些对象引用该 Entry，保留引用快照并标记来源记录已删除，不留悬空引用。
- 解除关联只删关联行（同 §3 纪律）。
- 备份恢复：新表自动被全库 backup/restore 覆盖；无需改脚本，但要补一条"含 daily_entries 的往返测试"。

## 7. 首页入口与写作接力的最小改造范围

首页结构（`app/page.tsx`）：Hero + 四模式（`:87-142`）→ 01B「先有想法，再有稿子」+ `TopicCapture compact`（`:148-159`）→ 02 五步（`:161-177`）→ 03 八条规则（`:179-204`）→ 04 不做的三件事（`:206-226`）→ 结尾 CTA（`:228-241`）。

不重做导航/视觉（需求 §10、§15）。最小改造：
- 01B 区旁新增一个独立 section「今天，留下一笔」：多行输入 + 可选类型 + 保存 + 历史入口 + 本地草稿；与现有 `TopicCapture`（选题捷径）并列，文案区分。**新建组件，不复用 TopicCapture**——因为需要幂等键、草稿、时区字段。
- 「继续写作」：`writing_outputs` 按 `workflowStatus` + `updatedAt` + 是否有 output_blocks 推导一个优先任务（`lib/db/schema.ts:1098-1121`、`lib/repo/writing-outputs.ts:278` 的 `getLegacyOutputView` 只读不迁移）；候选信号：最近编辑、有真实待处理事项、最近进展。不能只看创建时间或 AI 猜测。
- 「最近记录」「本周积累」：复用 P13.1/P13.2 的新 API，轻量列表 + 温和节奏展示，不做大卡片仪表盘。
- 帮助入口：复用 FirstVisitGuide / ContextHelp 的 localStorage 模式（`components/features/FirstVisitGuide.tsx:10`、`ContextHelp.tsx:10`），新增日记/回顾的情境提示。

写作接力优先级是**待拍板 DEC-CARRY**：按最近编辑时间 / 待处理事项 / 最近进展的加权，还是只按最近编辑时间（最简单可验证）。

## 8. 任务/统计是否需要定时任务

**结论：第一版不需要后台定时任务，全部按需生成（需求 §8、§7.4、§3.3.8）。**

代码事实：全仓没有 cron/schedule/webhook/邮件/push/提醒代码；`setTimeout/setInterval` 仅用于轮询/防抖/超时（`lib/llm/invoke.ts:88`）。没有可复用的调度基础设施，引入后台队列违反需求 §0.2、§13 的"不本末倒置"。

方案：
- 习惯统计在读取时按 owner 的 daily_entries + habit_activities **按需计算**（数据量小时直接聚合，量大后再考虑物化视图），不落定时任务。
- 每周回顾由用户点"生成本周回顾"触发（需求 §7.4），幂等键 = owner + week_start + model/prompt 版本，重复点击识别已有版本不重复扣费。
- P13.6 提醒只做**应用内轻提示**（进入首页时按设置显示温和提示），默认关闭、用户主动开启、可暂停；不开发邮件/短信/Push，不为引导默认订阅。

## 9. 数据迁移、回滚、测试清单

**迁移方案**（全部追加式，不改 0001–0022）：
- `0023_p13_daily.sql`：`daily_entries`、`daily_entry_relations`、`habit_activities`、`daily_entry_ai_runs`（P13.3）、`weekly_reviews`（P13.4）、`user_settings`（owner 时区）；全部带 owner_id + 归属索引 + CHECK 约束。
- `0024_p13_owner_profile.sql`（或并入作者包版本升级，无 DB DDL）：作者包 v1→v2 增加日记相关节。
- 不回填、不迁移任何旧 Topic/Idea/Writing 数据为 Daily Entry（需求 §11.5 语义不同）。迁移前 `npm run db:backup` 留 `.sha256`。

**回滚**：按逆序 drop 新表；无外键引用既有表，可安全回滚；作者包 v2 仍可导入 v1 旧包（缺节按空）。

**测试清单**（需求 §12，均为真库/真实 HTTP，不写假数据）：
- Repository 单元/集成：owner 隔离、跨用户读拒、幂等保存（同 requestId 重试不重复）、原文不可覆盖、编辑保留 updated_at/修改历史。
- 日期边界：DST 跳变/重复、UTC±14/±11 午夜、补录日期与创建时间口径、旅行改时区后历史日期不变、一日多笔日历只亮一天。
- 关联：关联 Topic/Idea/Task/Knowledge 两端 owner 校验、解除不删对象、删除 Entry 不留悬空引用。
- AI 派生隔离：原文与 AI 归纳/推断分离、推断不冒充作者确认、整理失败原文仍在、未点整理不调模型不产生费用。
- 周回顾：要点来源可展开、无记录显示暂无足够内容不编造、建议选题保存到 P12 带来源且不自动开题、重复生成幂等/版本化。
- 活动统计：entry_created 与 writing_progress 分开、仅真实正文变更计 writing_progress、打开/AI 自动操作不计、编辑不新增记录日。
- 导出恢复：作者包含日记节往返、备份全库含新表、删除/恢复符合规则。
- 端到端场景：需求 §12.1 的 15 个场景逐条验证。
- 门禁：typecheck / lint / check / build + P8–P13 全套回归无退化。

## 10. 待用户拍板的决策点

| 编号 | 决策 | 推荐 | 影响 |
| --- | --- | --- | --- |
| DEC-TZ | owner 时区存哪 | 新增 owner 级 `user_settings.timezone`，浏览器时区作默认 | 影响迁移与首页设置；与 REQ-001 跨设备兼容 |
| DEC-ENTRY-DEL | Daily Entry 删除方式 | 软删 `deleted_at` 可恢复，关联对象保留引用快照 | 影响删除 UI 文案与关联表语义 |
| DEC-CARRY | 继续写作优先级 | 最近编辑时间为主，有真实待办/最近进展为加分，非创建时间 | 影响首页接力实现复杂度 |
| DEC-REVIEW-MODEL | 周回顾/AI 整理是否接真实模型 | 本轮保持确定性 + 可选按需调用，未配置 Key 如实标记 | 与 P12 DEC-04 一致，不冒充 AI |
| DEC-REMINDER | P13.6 提醒范围 | 只做应用内轻提示，默认关闭，不接邮件/短信/Push | 无调度基建，避免本末倒置 |
| DEC-PROFILE-VER | 作者包版本 | v1→v2（格式名不变，缺节按空兼容） | 影响导出导入回归 |

以上均为推荐方案，未确认前不开始 P13.1 编码。用户可直接说"按推荐全部拍板，继续 P13.1"或指定修改项。
