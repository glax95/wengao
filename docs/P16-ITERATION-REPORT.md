# P16 迭代交付报告

> 范围：**P15.7 质量闭环补齐 + P14 思想采访与 P15.7 AI 选题库贯通**。
> 用户 2026-12-15 拍板：全量 8 阶段一次做完；默认 AI 模式（未配置明确降级、不冒充）；真实模型样本与作者主观验收列为外部条件。
> 质量证据边界见 `docs/P16-QUALITY-EVALUATION.md`；阶段 0 只读复核见 `docs/P16.0-REVIEW.md`；Worker 运行方式见 `docs/P16-WORKER-RUNTIME.md`。
> P17 墨屿跨产品协作不在本轮范围。

## 1. 结论

P16 已按用户拍板完成阶段 0—6 的全部实现：

- P15.7 遗留的 AI 依赖规则先出候选、来源先 limit 后过滤、作品只取一个正文块、稳定 requestKey 阻断再次扫描、候选语义更新与证据持久化、Worker 单主与来源事件闭环、取消后仍落库、回顾 partial 当缓存、候选状态机与合并校验等问题逐项关闭；
- Topic scope 真正进入 `/api/interviews/session` 与 WritingContext，教练 Prompt 显式引用选题标题、核心问题、确认角度、证据缺口、来源位置和写作任务画像；
- 正式 Topic 可直接开始/继续/暂停/恢复/总结/结束采访，回答提炼为素材候选并回链 Topic、Session、Question 与原始消息；未经作者确认不进入思想资产；
- 写作准备页把已确认素材、作者原话、未确认候选、AI/规则小结分层呈现；写作任务只能由作者显式创建；
- Worker 改为独立进程且用数据库行租约选主，来源事件有 lease、attempts、checkpoint、dead-letter 与 skipped；新内容不依赖用户访问页面即可进入发现链路。

三条纪律未被绕过：**原始回答不覆盖、所有读写 owner 隔离、候选与素材必须作者确认才进入正式资产或写作任务**。

## 2. 实施范围

| 阶段 | 交付 |
|---|---|
| 0 只读复核 | `docs/P16.0-REVIEW.md`：核对 HEAD `edd56ed` 与 P15.7 源码包一致，逐条判定需求第二章风险，明确 `topics` 是 owner 级实体、本轮只加可空派生归属 |
| 1 发现引擎与来源质量 | AI 独立于规则层、`modelStatus` 四态；来源日期下推与分页；作品多正文块按当前版本聚合；新扫描生成新 requestKey；候选语义更新与证据持久化；`themeKey` 与 `dedupeKey` 分离；状态机与合并校验 |
| 2 后台任务可靠性 | 0035 行租约与心跳；来源事件 claim/retry/dead-letter/skipped/checkpoint；SQL 原子并发上限；取消后不提交；partial 回顾可恢复；Worker 唯一运行方式文档化 |
| 3 P14 Topic scope 贯通 | 0036 `topics.scope_project_id`；采访 API 传 scope；跨项目/跨 owner 拒绝；Coach Prompt 显式成块 |
| 4 主题采访工作流 | Topic 详情采访区；开始/继续/换问/跳过/暂停/恢复/总结/结束；聊天工作台显示采访 scope 标签 |
| 5 素材候选与确认 | 候选带 `topicId/materialKind/evidenceKind`；回链问题与原话；作者确认才落思想卡；版本化采访小结 |
| 6 写作上下文贯通 | 四层素材进入 WritingContext；写作准备 API 与 UI；不自动创建任务，作者显式创建 |
| 7 质量验证与交付 | 全量门禁与回归、真实 HTTP 抽验、质量评测台账、源码包、交接文档、台账与提交 |

## 3. 本轮修复的真实缺陷

1. **AI 发现被规则层门控**：原实现要求规则先有候选才允许 AI 解释；现在 `mode='ai'` 时 AI 独立运行，未配置/失败/证据门禁拒绝分别标 `fallback/unconfigured`，不伪造成功。
2. **来源先 limit 后过滤**：日期筛选下推 SQL，分页 offset 后再返回，避免老于默认 cap 的来源被静默丢弃。
3. **作品只取一个正文块**：改为按最新 `contentVersion` 取全部块并按 `ordinal` 拼接。
4. **稳定 requestKey 阻断新扫描**：无显式 requestKey 时每次生成新 UUID；同一请求重放仍靠幂等键去重。
5. **候选语义更新丢字段**：保存时带入 `origin/lineage/quality/addedValue/themeKey/modelStatus/degradedReason`，并对旧数据兜底。
6. **相同主题不同角度误合并**：`themeKeyOf` 纳入 angle；旧调用无 themeKey 时以 `dedupeKey` 兜底。
7. **进程内 Worker 无跨实例单主**：数据库行租约替代 session advisory lock，兼容 Neon WebSocket 与本地 pg；失锁中止所有在途 controller。
8. **来源事件永久阻塞队列**：删除/禁用/不存在来源明确 skipped；失败可重试、过期回收、超限进 dead-letter。
9. **无执行器任务被标 done**：`executeP157Job` 明确抛错，任务进入 failed 而不是成功。
10. **owner 并发上限非原子**：改为 `INSERT ... SELECT WHERE count < cap`，超限 429，同幂等键重放仍返回既有任务。
11. **取消发生在模型返回后仍落库**：`completeJob` 前再次检查 `AbortSignal` 与取消表，命中则释放来源事件并取消任务。
12. **partial 回顾被当缓存**：缓存复用只限 `done/degraded`；正常路径先 partial，洞察保存成功后再 finalize。
13. **采访 scope 没进上下文**：`POST /api/interviews/session` 传 `interview.scope`，装配失败返回 409，不静默降级成项目级采访。
14. **混合消息问题未回链**：登记问题后调用 `setCurrentQuestion()`，否则后续回答候选的 `questionId` 为空。
15. **采访候选缺素材类型**：成候选时写入 `topicId/materialKind/evidenceKind`，确认卡保留完整 sourceRef。

## 4. 数据库迁移与备份

均为纯追加迁移，未修改任何已锁定迁移：

| 迁移 | 内容 | 迁移前备份 |
|---|---|---|
| `0034_p16_interview_context.sql` | 候选 P16 字段、采访小结表、扫描报告表、来源事件状态字段、候选回链字段 | `backups/wengao-20261215-084125.json`，87 表 / 9281 行，SHA-256 `9c67bb46…2a25` |
| `0035_p16_worker_lease.sql` | `p157_worker_leases`、`p157_worker_heartbeats` | `backups/wengao-20261215-085443.json`，89 表 / 9304 行，SHA-256 `5c4b6866…e713` |
| `0036_p16_topic_scope.sql` | `topics.scope_project_id` 可空派生归属与索引 | `backups/wengao-20261215-090407.json`，91 表 / 9397 行，SHA-256 `7682635b…51f9e` |

迁移注册于 `scripts/p13-migrate.mjs`，三次均在含真实历史数据的本地库成功应用，历史行数与内容不变。

## 5. 门禁与回归

静态门禁（2026-12-15 最终状态）：

| 门禁 | 结果 |
|---|---|
| `typecheck` | 0 error（`tsc --noEmit`） |
| `lint` | 0 warning / 0 error |
| `check`（含多 Agent 台账） | 43 PASS / 0 FAIL / 1 WARN（组件体积，已并入 DEBT-001） |
| `build` | 成功；`/api/p157/worker/status`、`/api/topics/[id]/{interview,materials,writing-prep}` 四个新增 API 均进入生产路由表 |

真库回归：27 套串行执行，**264 PASS / 0 FAIL**。分层明细：

| 分组 | 套数 | PASS |
|---|---:|---:|
| P13.8（timezone/idempotency/relations/progress-stats/review-version/reminder-state/browse/stats-perf） | 8 | 73 |
| P14（intent/session/context/coach/candidates/turn-safety/eval） | 7 | 73 |
| P15（review/relations/topics/growth/jobs/eval） | 6 | 62 |
| P15.7（reliability/discovery/eval） | 3 | 38 |
| P16（worker/scope/interview） | 3 | 18 |
| **合计** | **27** | **264** |

候选状态机修复（见下节）后，对受影响的 `check:p15-3-topics`、`check:p15-7-discovery`、`check:p15-7-eval`、`check:p16-interview` 补跑，分别 10 / 19 / 5 / 5 PASS，全部恢复通过；非受影响套不需要重跑。

构建环境提示：工作台会给 Node 注入文件系统 shim 导致 webpack 缓存写入假失败，用 `env -u NODE_OPTIONS npm run build` 绕过（DEBT-004，非代码缺陷）。

## 6. 真实 HTTP 抽验

在 `next start` 生产构建（3100 端口）加独立 Worker 进程的真实环境下执行，未注入 fetch、未调用真实模型（发现链路走 `rule` 模式）。三套全过，共 **21 PASS / 0 FAIL**：

| 脚本 | 结果 | 覆盖 |
|---|---|---|
| `check:p15-http` | 10 PASS / 0 FAIL | 202 异步回顾 → 轮询 → 读结果、任务历史刷新可见 |
| `check:p15-7-http` | 5 PASS / 0 FAIL | 页面、异步发现、候选详情/跨 owner 隔离、作者确认转正式选题 |
| `check:p16-http` | 6 PASS / 0 FAIL | Worker 状态真实可读、候选转 Topic、Topic 采访 scope 落库、写作准备四层、素材跨 Topic 隔离、跨 owner/project 全拒 |

过程中修复两个真实问题，均非「放宽断言」：

1. **候选转选题被自己的状态机拒绝**：`confirmTopicCandidate()` 先把候选置 `confirmed`，随后 `actOnCandidate()` 用 `to_topic` 白名单校验时拒绝了已确认态。修正为已确认候选允许幂等转选题，且确认后写入 `topicId` 时不再把状态错误改写。P15.7 / P16 的「转正式选题」此前实际不可用，修复后两套 HTTP 全过。
2. **P16 HTTP 脚本断言字段名与路由不一致**：路由返回 `sessionId`，脚本读了 `session.id`；且 Topic 无缺口时规则层如实返回「找不到足够具体的缺口」，不伪造问题。断言改为接受诚实降级结果并强制校验 `modelStatus`，不把降级冒充成成功。

抽验中确认的真实降级行为：无模型 Key 时 `modelStatus='unconfigured'`，Topic 采访返回如实说明而不是包装成 AI 成功；无缺口时不伪造采访问题。

## 7. 变更文件清单

本轮 P16 相对基线 HEAD `edd56ed` 的改动（受控文件，不含 `.env.local`/`backups`/`.pgdata`/`node_modules`/`.next`）：

- 迁移：`db/migrations/0034_p16_interview_context.sql`、`0035_p16_worker_lease.sql`、`0036_p16_topic_scope.sql`（新增）；`scripts/p13-migrate.mjs`（注册）。
- 数据层：`lib/db/schema.ts`；`lib/repo/{interview-candidates,interview-sessions,p157-candidates,thought-reviews,topic-interview-summaries}.ts`（新增/修改）。
- 业务层：`lib/p157/{ai-discovery,discover,job-handler,rule-discovery,sources,text,types,worker,source-events,worker-lease}.ts`（新增/修改）；`lib/p15/{jobs,review-service}.ts`；`lib/p16/topic-interview-summary.ts`（新增）；`lib/agent/{coach-generation,interview-control,orchestrator,writing-context}.ts`。
- API：`app/api/p157/{discover,worker/status,candidates/[id]/action}/route.ts`；`app/api/p15/{review,jobs}/route.ts`；`app/api/interviews/session/route.ts`；`app/api/chat/route.ts`；`app/api/topics/[id]/{interview,materials,writing-prep}/route.ts`（新增）。
- 前端：`components/features/{TopicInterviewSection（新增）,TopicDetailPanel,ChatWorkspace,WorkbenchShell}.tsx`；`app/topics/[id]/page.tsx`；`app/studio/[id]/workbench/page.tsx`；`instrumentation.ts`。
- 回归与文档：`scripts/check-p16-{worker,scope,interview,http}.mjs`（新增）、`scripts/p15-worker.mjs`、`package.json`、`.env.example`；`docs/P16.0-REVIEW.md`、`docs/P16-WORKER-RUNTIME.md`、`docs/P16-QUALITY-EVALUATION.md`、`docs/P16-ITERATION-REPORT.md`（新增）；`LEDGER.md`、仓库外 `交接文档.md`。

## 8. 已知债务与边界

- 真实模型采访样本（≥5 主题 × ≥3 轮）与作者主观验收未执行，见 `docs/P16-QUALITY-EVALUATION.md` §4；
- P13.8 DEBT-029 两周真实用户验证仍是外部条件；
- 公网多副本下的 Neon WebSocket 事务与 Worker 单主未实测；
- 组件体积 WARN：`TopicDetailPanel.tsx` 因集成采访区超过 200 行建议值，并入既有 DEBT-001 排期；
- 超 cap 历史来源检索、多正文块完整性、非法候选状态转换已实现但未单独写自动断言。

## 9. 启动与验证说明

```bash
# 开发库（本机 embedded Postgres）
npm run db:dev
npm run db:migrate:p13

# 生产构建与真实 HTTP 抽验
env -u NODE_OPTIONS npm run build
PORT=3100 npm run start
npm run worker:p15            # 另一个终端；唯一正式 Worker 运行方式
npm run check:p15-http
npm run check:p15-7-http
npm run check:p16-http

# 数据库回归
npm run check:p15-7-reliability
npm run check:p15-7-discovery
npm run check:p15-7-eval
npm run check:p16-worker
npm run check:p16-scope
npm run check:p16-interview
```

构建环境提示：工作台会给 Node 注入文件系统 shim 导致 webpack 缓存写入假失败，用 `env -u NODE_OPTIONS npm run build` 绕过（DEBT-004，非代码缺陷）。
