# 问稿 P8：数据安全与系统可靠性实施方案（L3）

> 日期：2026-12-11 21:46
> 需求真源：`/Users/gaoxing/Downloads/wengao-p8-p10-non-ux-iteration-requirements.md`（逐字需求文档）
> 探索方式：`oil-explore` 三路只读摸底 + 本地库只读孤儿扫描
> 阶段性质：**P8.0 盘点与方案**；本文定稿前不改业务代码、不执行迁移、不删数据
> 后续：P8 收口后再依次做 P9（AI 思想写作能力）、P10（知识资产与作者个性化），不混进 P8

---

## 0. 结论

P8 的外部要求都能落到现有 Next.js 全栈 + Drizzle/Postgres 架构上，不需要换技术栈，也不碰 UI/UX。真正要补的是四类「可靠性承诺与实际代码不一致」：

1. **配额**：最后 1 个额度可能被扣掉却拒绝调用；退款只在进程内存中防重，没有数据库级幂等。
2. **任务与幂等**：`runTurn()` 创建任务后缺少全异常路径终态；聊天和高成本操作没有统一服务端幂等记录，断线重试可能重复写消息、重复调模型。
3. **数据与密钥**：项目删除只覆盖四张表且不在同一事务；章节正文没有版本历史；备份是明文 JSON；会话签名密钥与数据加密密钥共用 `SESSION_SECRET`。
4. **追踪与边界**：外部资料进入 Prompt 时只标来源，没有明确「不可信数据」边界；没有 `turnId` 串起消息、任务、快照、模型调用；CI 仍用 Node 20 而项目声明 Node ≥22。

本轮严格按需求文档第 21 节顺序推进：**P8.0 → P8.1 → P8.2 → P8.3 → P8.4/P8.5/P8.7 → P8.6/P8.8 → P8.9 → P8.10**。每阶段先写失败测试或隔离库演练，再改代码；高风险改动收尾跑 `oil-code-review`。

**P8 最终交付物**（需求 §23）固定为：`docs/P8-IMPLEMENTATION-PLAN.md`（本文）、`docs/P8-ITERATION-REPORT.md`、`docs/P8-DATA-LIFECYCLE.md`、`docs/P8-KEY-MANAGEMENT.md`、数据库迁移文件、自动化测试/CI 调整、隔离库恢复演练记录。后两份文档在 P8.4/P8.7 实施时落盘，不在 P8.0 预写空文档。

---

## 1. 工作区与分支状态（需求 §22.1）

| 项 | 事实 |
|---|---|
| 仓库 | `/Users/gaoxing/WorkBuddy/2026-11-05-01-00-59/wengao`，独立 git 仓库 |
| 当前分支 | `main`，`HEAD = d26199e`（`feat(ux-7.6): 浏览器走查验收与恢复阶段漂移修复`） |
| 工作区 | `git fetch --quiet && git status -sb` 显示 `## main`，除本文件 `?? docs/P8-IMPLEMENTATION-PLAN.md`（P8.0 新增待提交）外无未提交改动；不覆盖任何 UX-7 内容 |
| UX-7 状态 | UX-7.0~7.6 已全部提交（`8bf95b7`/`8f4f440`/`d214313`/`f23e15a`/`a73bf22`/`9237a01`/`d26199e`），不在本轮覆盖、回滚或重复改造 |
| 本地库 | `.env.local` 指向本地 embedded Postgres；只读扫描未改任何行，未连生产库 |
| 机械自检基线 | `npm run check` 43 PASS / 0 FAIL / 1 WARN（组件体积，DEBT-001） |

**保护动作**：P8 实现阶段在独立 Worktree 中按互不重叠的文件组派发；不覆盖 UX-7 提交，不改 UX-7 页面、导航、编辑器、移动端或截图。

---

## 2. 需求 → 当前实现 / 调用方 / 表 / API 映射（需求 §22.2）

| 阶段 | 当前实现锚点 | 调用方 | 相关表 | 相关 API |
|---|---|---|---|---|
| P8.1 | `lib/llm/quota.ts:14-50`（todayKey/quotaStatus）、`:58-87`（consume/refund）；`lib/llm/invoke.ts:107-126`（占额/退款）；`lib/db/schema.ts:390-404`（llm_quotas） | `invokeModel` 所有模型调用 | `llm_quotas`、`llm_calls`（`:589-615`） | 无独立配额 API，统一由 `invokeModel` 入口把守 |
| P8.2 | `lib/repo/conversation.ts:148-168`（createAgentTask）、`:174-222`（finishAgentTask CAS）；`lib/agent/orchestrator.ts:97-381`（runTurn）；`lib/db/schema.ts:209-230`（agent_tasks） | `/api/chat`、首轮路由、runTurn | `agent_tasks`、`messages` | `app/api/chat/route.ts`、`/api/projects/[projectId]/first-response` |
| P8.3 | `lib/repo/conversation.ts:67-134`（appendMessage dedupeKey）；`lib/repo/first-run.ts:58-201`（首轮幂等）；`app/api/chat/route.ts` | 聊天、消融、复盘 | `messages`、`project_first_runs`、新增幂等记录表 | `/api/chat`、消融与复盘路由 |
| P8.4 | `lib/repo/writing.ts:180-187`（deleteProject 仅删四表）；`app/studio/actions.ts:393-399` + `lib/repo/rules.ts:313-317`（额外清规则） | 项目删除 Server Action | 全部项目作用域表，见 §3 | Server Action `deleteProjectAction` |
| P8.5 | `lib/repo/writing.ts:213-225`（updateChapter 直接 UPDATE）；`lib/repo/drafts.ts:60-83`（事务只改 body + 项目时间）；`lib/db/schema.ts:113-132`（chapters） | 章节编辑器、草稿采纳、历史恢复 | `chapters`、新增 `chapter_versions` | `saveChapterAction`、`adoptDraftAction` |
| P8.6 | `app/api/export/[id]/route.ts`（Markdown 导出）；`scripts/backup.mjs:32-68`、`scripts/restore.mjs:24-154` | 导出页、运维备份 | 项目全部表 | 新增资产包导出/导入 API，扩展 backup/restore |
| P8.7 | `lib/crypto/secret.ts:7-27`（v1 从 SESSION_SECRET 派生）；`lib/auth/token.ts:22-45`（同密钥签 cookie）；`lib/repo/llm-settings.ts:27,57-74,99` | 凭证加解密、匿名会话 | `llm_settings`、`knowledge_sources.credential` | `/settings` |
| P8.8 | `lib/repo/writing.ts:117,127,190,246,255,278,288,303` 等只收 `projectId`；`assertOwnerProject` 在 `writing.ts:117,316-339`、`rules.ts:301,314` | 页面/Action/API 先查归属 | 全部项目作用域表 | 所有项目读写端点 |
| P8.9 | `lib/agent/research.ts:9-10,123-152` → `lib/agent/handlers.ts:263-305` → `lib/agent/writing-context.ts:189-192` → `handlers.ts:327-349` buildDraftPrompt | 研究员检索、起草 Prompt | `knowledge_sources`、`idea_cards` | `/api/knowledge`、检索/起草链路 |
| P8.10 | `lib/agent/orchestrator.ts:97-381`、`lib/llm/invoke.ts`、`lib/repo/agent-context.ts`；`.github/workflows/standards.yml:27`、`.github/workflows/p6.yml:18`（Node 20），`package.json:67-69`（Node ≥22） | 全部任务与门禁 | `agent_tasks`、`llm_calls`、`writing_context_snapshots`、`agent_handoffs`、`messages` | CI + 追踪查询脚本 |

---

## 3. 表 owner/project 归属清单（需求 §22.3）

只读扫描 `information_schema.columns` 得到 31 张含 `owner_id`/`project_id` 的表，本地库共 33 张基表、5 条迁移记录。

### 3.1 项目作用域（同时有 owner_id + project_id，删除/归档时需处理）

`messages`、`agent_tasks`、`idea_cards`、`outline_proposals`、`writing_context_snapshots`、`agent_handoffs`、`llm_calls`、`ablation_experiments`、`ablation_versions`、`ablation_evaluations`、`rule_preferences`、`writing_context_snapshots`、`project_revisions`、`project_first_runs`、`draft_adoptions`、`works`。

### 3.2 仅 project_id（归属通过 project 间接判定）

`project_rules`、`rule_judgments`、`chapters`、`interviews`、`audits`、`ablation_provenance`、`ablation_conclusions`。

### 3.3 仅 owner_id（作者级，项目删除不得误删）

`users`（id 即 owner）、`rules`、`knowledge_sources`（`project_id` 可空：空=作者级知识源）、`style_profiles`、`llm_settings`、`rule_meta`、`llm_quotas`。

### 3.4 间接归属（通过 work_id / rule_id / experiment_id）

`work_metrics`、`growth_experiments`（`work_id` → `works.project_id/owner_id`）、`rule_meta`（`rule_id` → `rules.owner_id`）。

**结论**：P8.4 的 `ProjectOwnedDataMap` 必须逐表写明「关联键 + 删除顺序 + 保留/删除」，不能按表名猜测；P8.8 必须把所有项目作用域仓储统一改成 `ownerId + projectId` 入参，SQL 同句带双条件。

### 3.5 表关系与删除依赖图

当前 schema 没有显式 `REFERENCES`，所以这里描述的是**应用层删除顺序**，不是数据库级联顺序：

```text
users (owner)
└─ projects (project_id, owner_id)
   ├─ chapters ── chapter_versions(P8.5 新增)
   │  ├─ interviews.chapter_id
   │  └─ ablation_experiments.chapter_id
   ├─ messages / idea_cards / outline_proposals
   ├─ writing_context_snapshots ── agent_handoffs(task_id) ── llm_calls(task_id)
   ├─ agent_tasks ── project_first_runs.task_id / draft_adoptions
   ├─ project_rules / rule_judgments / rule_preferences
   │  └─ rules(owner 级，只删关联不删规则本体)
   ├─ ablation_experiments ─┬─ ablation_versions
   │                        ├─ ablation_evaluations
   │                        ├─ ablation_provenance
   │                        └─ ablation_conclusions
   └─ works ─┬─ work_metrics
             └─ growth_experiments

作者级保留（不随项目删除）：rules / rule_meta / style_profiles / llm_settings /
llm_quotas / knowledge_sources(project_id IS NULL) / users
```

删除顺序按「先子后父、先任务后任务产出、先作者级关联后项目本体」执行；新增外键只加 `RESTRICT` 或等价应用层检查，不直接加 `CASCADE` 到作者级数据。

---

## 4. 项目删除保留/删除策略（需求 §22.4）

| 类别 | 表 | 彻底删除 | 归档 | 依据 |
|---|---|---|---|---|
| 项目正文与结构 | `chapters`、`interviews`、`audits`、`outline_proposals` | 删除 | 保留，项目标记 archived | 项目私有内容 |
| 对话与思想 | `messages`、`idea_cards`、`writing_context_snapshots`、`agent_handoffs`、`draft_adoptions` | 删除 | 保留 | 含作者原话与 AI 推断，归档只停写 |
| 任务与审计 | `agent_tasks`、`llm_calls`、`project_first_runs` | 删除业务明细 | 仅保留最小化 `project_deletion_events`（owner/project/id/time/reason，不含正文） | 审计最小必要 |
| 规则 | `project_rules`、`rule_judgments`、`rule_preferences` | 删除 | 保留 | 项目级判断与偏好 |
| 消融与作品 | `ablation_*`、`works`、`work_metrics`、`growth_experiments` | 删除 | 保留 | 用户主动选择导出时可纳入资产包 |
| 作者级 | `rules`、`rule_meta`、`style_profiles`、`llm_settings`、`llm_quotas`、`knowledge_sources(project_id IS NULL)` | **不删** | 不动 | 跨项目个人资产 |
| 运行中的任务 | `agent_tasks.status IN ('running','pending')` | 删除前先拒绝或显式取消；默认策略 = 拒绝删除并返回冲突，要求用户先取消/等待 | 同左 | 防止后台继续写孤儿 |

删除事务必须在 `writeTransaction` 内按依赖顺序执行，任一步失败整体回滚；审计事件只写最小元数据。

---

## 5. 孤儿扫描 SQL 与本地结果（需求 §22.5）

扫描口径：对每张含 `owner_id`/`project_id` 的表，分别检查 `project_id` 无对应 `projects`、`owner_id` 无对应 `users`、以及双字段存在时 owner 不一致。SQL 模板：

```sql
-- 项目孤儿
SELECT count(*) FROM "<table>" t
LEFT JOIN projects p ON p.id = t.project_id
WHERE t.project_id IS NOT NULL AND p.id IS NULL;

-- owner 孤儿
SELECT count(*) FROM "<table>" t
LEFT JOIN users u ON u.id = t.owner_id
WHERE t.owner_id IS NOT NULL AND u.id IS NULL;

-- owner/project 错配
SELECT count(*) FROM "<table>" t
JOIN projects p ON p.id = t.project_id
WHERE p.owner_id <> t.owner_id;
```

**本次只读扫描结果（本地库，未清理）**：

| 异常 | 数量 |
|---|---:|
| `projects.owner_id_orphan` | 67 |
| `rules.owner_id_orphan` | 3445 |
| `project_rules.project_id_orphan` | 392 |
| `writing_context_snapshots` project/orphan | 276 / 278 |
| `agent_handoffs` project/orphan | 250 / 252 |
| `llm_calls` project/orphan | 168 / 168 |
| `idea_cards` project/orphan | 54 / 56 |
| `messages.owner_id_orphan` | 6 |
| `agent_tasks.owner_id_orphan` | 2 |
| `llm_settings.owner_id_orphan` | 1 |
| `ablation_conclusions` project/orphan | 8 / 8 |
| `ablation_provenance` project/orphan | 18 / 18 |
| `outline_proposals` project/orphan | 18 / 18 |
| `project_revisions` project/orphan | 4 / 6 |
| `chapters.project_id_orphan` | 4 |
| `style_profiles.owner_id_orphan` | 3 |

`owner_project_mismatch` 本次为 0。基础行数：users 102、projects 160、tasks 49、messages 158、rules 3747、llm_settings 1。

**策略**：这些是历史回归脚本清理不完整留下的本地脏数据，不在 P8.0 自动删除、不 migrate 回填、不用重建库规避。P8.4 先实现 `ProjectOwnedDataMap` 与未来删除的精确事务；P8.8 增加归属测试；是否清理历史孤儿单列运维决策，须先备份并隔离验证。

---

## 6. 迁移计划与旧数据兼容（需求 §22.6）

新增迁移从 `0006` 起编号，逐个在隔离库验证，且保留现有 `0005_ux7` 不变；本地 `0004_p7` checksum drift 属历史遗留，不放宽校验、不篡改历史迁移。

| 迁移 | 结构变化 | 旧数据兼容 |
|---|---|---|
| `0006_p8_quota.sql` | `llm_quota_reservations` 新表：`id/owner_id/day/kind/reservation_key/status/created_at/committed_at/refunded_at/expires_at`；`llm_calls.reservation_id` 可空列 | 旧 `llm_calls` 为 NULL，不影响审计；旧 `llm_quotas.used` 保留，reservation 只管新增占额 |
| `0007_p8_tasks.sql` | `agent_tasks` 加 `turn_id/started_at/finished_at/heartbeat_at/error_kind`；`messages`、`writing_context_snapshots`、`agent_handoffs`、`llm_calls`、`idea_cards` 加可空 `turn_id`；`idempotency_operations` 新表 `(owner_id, operation, key, request_hash, status, task_id, result_ref, created_at)`，唯一键 `(owner_id, operation, key)` | 旧行数组成员为 NULL，现有查询不变；幂等表新写旧读，老请求无 key 走原路径；一个 turnId 可查全部链路 |
| `0008_p8_lifecycle.sql` | `projects.archived_at/deleted_at`；`chapters.content_version` 默认 1；`chapter_versions` 新表；`project_deletion_events` 新表（owner/project/action/at/reason/table_counts，不含正文） | 旧章节 content_version=1，历史为空；不回填不重建；归档字段空=正常；删除事件表让 P8.4 审计可查但不保留正文 |
| `0009_p8_crypto.sql` | `llm_settings.api_key_encrypted` 与 `knowledge_sources.credential` 保持 text，仅约定 `v2:<keyId>:...` 新格式 | v1 密文继续可读；轮换脚本成功后才替换；不新增明文字段 |

### 6.1 数据库备份加密设计（补需求 §6.3/§24）

- **保留现状**：`scripts/backup.mjs:32-68` 的 `REPEATABLE READ READ ONLY` 一致性快照、SHA-256 校验和、`0600` 权限全部保留；`scripts/restore.mjs:24-154` 的 checksum/格式/表列一致性/FK 拓扑校验与 `--i-know-this-overwrites` 生产保护不降级。
- **新增能力**：`backup.mjs --encrypt` 用独立备份密钥 `BACKUP_ENCRYPTION_KEY`（与 `SESSION_SECRET`、`APP_ENCRYPTION_KEY` 三者分离）对 JSON 备份做 AES-256-GCM；文件格式 `wgbk2:<kdf>:<salt>:<iv>:<tag>:<ciphertext>`，密钥不写文件/日志/仓库。
- **恢复顺序**：先校验外层文件 SHA-256 → 读取格式版本/KDF 参数 → 用备份密钥解密并验证 GCM tag → 再进入原 restore 的 JSON/schema/topology 检查 → 最后进入既有显式破坏性授权。错误密钥或篡改密文在进入 TRUNCATE/INSERT 前失败。
- **兼容**：无 `--encrypt` 的旧明文备份继续可恢复；`restore.mjs` 按文件头自动识别 `wgbk2` 与旧 JSON，不静默覆盖旧备份。
- **测试**：`check:p8-assets` 增加隔离库加密备份→恢复闭环、错误密钥拒绝、篡改 tag 拒绝、旧明文备份兼容四项；演练记录写实际 PostgreSQL 版本、表数、行数和关键样本校验。

**回滚**：每份迁移只增列/增表/加部分索引，不删历史行；回滚按逆序 drop 新增列/表。破坏性结构变更前先跑 `npm run db:backup` 到隔离目录，并在隔离库演练恢复。已写入的 `archived_at/deleted_at`、`chapter_versions`、`project_deletion_events` 与幂等记录在回滚前必须导出为 JSON 快照，不因 drop 列而静默丢失审计证据。

---

## 7. 测试方案（需求 §22.7、§22.8）

### 7.1 配额（P8.1）

- 新增 `check:p8-quota`（真库，注入 fetch，不打真实网络）：
  - `0/limit` 占额成功并调用模型 1 次；`limit-1/limit` 占额成功、模型调用 1 次、最终 used=limit；`limit/limit` 占额失败、模型调用 0 次、used 不变。
  - 并发 N 个请求争抢最后 1 个名额：恰好 1 个 reservation=reserved/committed，其余明确配额不足；最大 used ≤ limit。
  - 同一 reservation 重复退款两次：DB 只从 `reserved → refunded` 一次，used 不变二次。
  - 跨 UTC 零点：占额日与退款日都用 reservation.day，不用当前日期。
  - custom（自备 Key）调用不写 `llm_quotas` 也不写 reservation；keyless 未配置不占额。
- 断言「模型是否真实被调用」用注入 fetch 的调用计数，不只查 used。

### 7.2 任务异常、断连与数据库异常（P8.2/P8.3）

- 新增 `check:p8-tasks`：在 handoff 前、Handler 中、思想卡落库、Agent 回复落库、finish 前分别注入异常；每例断言 task 进入 `failed/finishedAt/error_kind`，用户消息仍可读，已提交产出保留。
- 僵尸检测：插一条 `running + heartbeat_at` 超阈值任务，调用清理函数后只标 `failed`，绝不重新调用 LLM；已结束任务不受影响。
- 并发结束同一任务：两个 CAS 更新只有一个成功。
- 客户端断连：模拟 AbortController，任务进 `cancelled`，不得记为 done。
- 幂等：相同 key 连续 3 次 + 并发同 key → 1 条用户消息、1 个任务、1 次模型调用；同 key 不同 requestHash → 409 conflict；不同 key 相同文本 → 两次独立操作；原 key 重试返回 in_progress/原结果。

**统一阈值与 GC**：任务心跳写入间隔 30s；`agent_tasks` 超过 15 分钟无心跳且仍 `running` 才判僵尸；`llm_quota_reservations` 30 分钟未结算置 `expired`，由定时/按需 GC 只对 `reserved` 做条件退款，不重复退；`idempotency_operations` 保留 7 天，清理时只删幂等记录，不删其关联业务数据。阈值写进常量文件，测试用可注入时间在秒级完成，不改生产默认值。

### 7.3 数据、资产与密钥

- `check:p8-delete`：造覆盖全部项目表的数据，删除后项目作用域归零，作者级/其他项目不变；中间步骤注入 DB 异常验证回滚；跨 owner 删除无副作用；运行中任务删除被拒。
- `check:p8-chapters`：版本递增、CAS 冲突、历史恢复产生新版本、保护版本不被覆盖。
- `check:p8-assets`：导出/导入闭环，篡改/超大/高版本包拒绝，导入失败无半成品；导出包 grep 无密钥明文。
- `check:p8-keys`：v1 兼容、v2 新密钥、错误密钥 unreadable、轮换数量核对、失败保留旧密文。
- 恢复演练记录落在 `docs/P8-ITERATION-REPORT.md`，包含实际隔离库版本、表数、行数和样本校验。

### 7.4 局部快测与总门禁

- 阶段快测：`npm run check:p8-quota`、`check:p8-tasks`、`check:p8-delete`、`check:p8-chapters`、`check:p8-assets`、`check:p8-keys`、`check:p8-prompt`、`check:p8-trace`。
  - `check:p8-trace` 必须用一个 turnId 联查到用户消息、Agent Task、WritingContext 快照、handoff、LLM 调用和新增思想对象/章节版本；扫描日志断言无明文 Key、完整 Prompt、Cookie、SESSION_SECRET 或数据库密码。
- 回归快测：`npm run check:llm`、`check:polish`、`check:p6-2`、`check:p6-4`、`check:p7`、`check:ux7-first`、`check:ux7-chat`、`check:p6-1-2`。
- 合并门禁：`npm run check`、`npm run typecheck`、`npm run lint`、`NODE_OPTIONS= npm run build`、`npm run db:migrate`（隔离库）、全套 `check:*`、隔离库恢复演练。真实模型测试单独受控，不进普通 CI。

---

## 8. 密钥 v1 → v2 兼容与轮换（需求 §22.9）

- 现状：`lib/crypto/secret.ts:7-27` 用 `sha256(SESSION_SECRET)` 派生 AES-256-GCM，格式 `v1:<iv>:<tag>:<ct>`；同一 `SESSION_SECRET` 也用于 `lib/auth/token.ts` cookie HMAC。
- 新配置：`APP_ENCRYPTION_KEY`（独立随机 32 字节 base64）与可选 `APP_ENCRYPTION_KEY_ID=v2`；不再从 `SESSION_SECRET` 派生新密钥。
- 新格式：`v2:<keyId>:<iv>:<tag>:<ct>`。解密 API 返回 `ok | empty | unreadable | unsupported_version`，不得把不可读伪装成未配置。
- 兼容：v1 继续用 `SESSION_SECRET` 派生解密；v2 优先用 `APP_ENCRYPTION_KEY`。业务层只见「可读/不可读」，不暴露错误细节。
- 轮换工具：`scripts/rotate-encryption-key.mjs --dry-run` 扫描 `llm_settings.api_key_encrypted` 与 `knowledge_sources.credential`，输出 v1/v2 数量与解密成功/失败；确认后逐行事务更新，失败行保留原密文，成功/失败计数落报告；不在日志打印密文或明文。
- 分离策略：`SESSION_SECRET` 轮换只影响 cookie；`APP_ENCRYPTION_KEY` 轮换只影响数据密文；两者不得互相强制重签或重置匿名身份。

---

## 9. 实施顺序、验收与回滚（需求 §22.10）

| 顺序 | 阶段 | 完成标准 | 回滚 |
|---|---|---|---|
| 1 | P8.1 配额 | §7.1 全过，custom 不受影响 | 回滚代码 + drop `0006` 新增表/列；旧 used 不动 |
| 2 | P8.2 任务终态 | 异常注入/僵尸/并发全过 | 回滚代码 + `0007` 新增列可空，不删历史 |
| 3 | P8.3 幂等 | 重复/并发/冲突/断连全过 | 回滚幂等路由，保留记录表但停用 |
| 4 | P8.4/P8.7 | 删除事务与跨 owner 测试；v1/v2 轮换测试 | 删除/密钥改动先在隔离库演练；保留备份 |
| 5 | P8.5 | 版本、恢复、CAS 冲突测试 | `0008` 新表可空，回滚代码后旧章节继续可写 |
| 6 | P8.6/P8.8 | 资产包闭环、恢复演练、归属矩阵 | 回滚导入 API，保留导出数据文件；不改历史密文 |
| 7 | P8.9 | 注入语料不越权、不改装系统指令 | 纯 Prompt 层改动，回滚代码即可 |
| 8 | P8.10 | CI Node 22、turnId 链路可查、敏感信息扫描 | 回滚 workflow/字段写入，审计数据保留 |

P9 在 P8 报告与全量门禁通过后启动，先设计 AI 质量评测集和角色输入/输出 Schema；P10 在 P9 上下文与检索接口稳定后启动。用户要求「一口气做到 P10」，因此不等待逐阶段确认，但每阶段仍保留门禁与报告。

---

## 10. 本期明确不做

- 不改 UI/UX、导航、首次体验、编辑器交互、移动端、截图走查（UX-7 已收官）。
- 不把六个 Agent 无差别改成 LLM 调用；不全量向量化；不做复杂知识图谱或自动多 Agent 群聊。
- 不清空数据库、不删历史项目、不重建数据库绕过迁移；本次孤儿扫描结果只报告不自动清理。
- 不导出明文 API Key、Cookie、SESSION_SECRET 或数据加密密钥；不降低恢复脚本保护等级。
- 不自动重放超时任务；僵尸任务只标失败，显式重试由客户端用新幂等键发起。
- 不把模型输出或 AI 推断写成作者已确认的思想资产。
