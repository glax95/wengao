# 问稿 P6 迭代报告

> 日期：2026-12-11  
> 对照规格：`docs/05-P6实施方案.md`  
> 需求真源：用户 P6 长文「真实 AI 写作体验与产品质量迭代」、长期文档 `docs/01`、`docs/02`、`docs/03`  
> 代码范围：`4fa948c..9a7d357`，共 5 个提交、54 个文件、+3226 / -180 行

---

## 0. 结论先说

P6 五个阶段已全部实施并通过本地验收：

- **功能与工程验收：通过**。确定性缺陷已修，写作上下文与调用审计已落地，消融实验有溯源与结论状态，安全/CI/备份可用，真实会话体验流程走通。
- **真实 AI 验收：PENDING（待配置）**。本机没有 `LLM_KEYLESS_ENDPOINT` / `LLM_KEYLESS_TOKEN`，`llm_settings` 无自备 Key；所有 AI 相关验证只证明调用链、降级、重试、审计与退款正确，**未证明真实模型输出质量**。
- **公网上线：未执行（阻塞）**。仍缺 Neon 连接串与域名（REQ-002）；账号/跨设备同步仍待运营决策（REQ-001）。
- 本报告不把「按钮可点」「HTTP 200」「注入 fetch 成功」当作真实 AI 通过。

三条不变纪律未被削弱：**无依据不落库、不给总分、核心规则作者签字**。

---

## 1. 分阶段完成情况

| 阶段 | 提交 | 实际完成 | 验收 |
|---|---|---|---|
| P6-1 修确定性问题 | `bed7e63` | 章节导航指向真实章节；全站去「不代写」旧定位；复盘退款覆盖降级/异常/落库失败且一次请求最多退一次；6 个项目页越权/不存在返回 404；`ActionNotice` + `redirectWithNotice` 统一 12 个 Server Action 反馈、防开放重定向；DNA 成功/失败分色；移动端保留主导航 | `check:p6-1` 27 项全绿；dev 3000 与生产 3100 两种模式 HTTP 均通过 |
| P6-2 真实 AI 与上下文 | `96088eb` | `WritingContext` 确定性组装目标/原话/观点/素材/反证/未决/结构/检索，带来源与 id、AI 推断单列；`AgentHandoff` L1+ 每轮落库、L0 不越界；`invokeModel` 统一占额→重试→逐次审计→退还；新增 `resume` 意图；起草前无作者观点先追问 | `check:p6-2` 真调仓储/引擎全绿；起草/复盘/消融退款口径中起草已统一 |
| P6-3 消融可信度 | `6fd801c` | 实验溯源记录模型/Prompt 哈希/条件/生成状态，不存明文；结论状态只前进 pending→preliminary→supported→long_term；原子 upsert 防并发倒退；详情页展示生成条件与结论；不污染 P5 偏好与 `decidedVariant` | `check:p6-3` 5 组全绿，含跨项目伪造与并发断言 |
| P6-4 工程与安全 | `ef8e333` | API 写请求同源校验 + 2MB 上限；CSP 改每请求 nonce，去掉生产 `script-src 'unsafe-inline'`；首屏脚本带 nonce；SSE 断连吞错纳入回归；逻辑备份/恢复脚本；CI 跑迁移/构建/14 套回归 | `check:p6-4` 真 HTTP 全绿；备份→临时库迁移→恢复 30 表 / 2541 行一致 |
| P6-5 体验验收 | `9a7d357` | 真实签名会话走起步→想法→追问→检索→框架→改观点→起草→审查→恢复→导出的完整链路；桌面/移动端 UA + CSS 验收；修复「找素材」未被意图识别 | `check:p6-5` 全绿，如实标注起草降级与「非真机」 |

---

## 2. 用户可见变化

1. **开题更轻**：`/studio/new` 只填工作名，进去就能聊；完整地基表单仍在 `/setup`。
2. **写作过程可连续**：能说零散想法、让教练追问、从知识源带出处找素材、排框架、改观点、起草、审查，并用「继续刚才的文章」恢复最近阶段。
3. **操作有反馈**：关键保存/删除/审校动作不再静默失败，成功与失败都会回来源页提示。
4. **章节不再错链**：工作台章节链接进入对应章节编辑页。
5. **实验更可信**：能看到本次生成的模型条件、Prompt 哈希、规则改前改后、结论状态与证据数；AI 意见明确标 `model-opinion`。
6. **黑白双主题与移动端可用**：P4 已落地，P6-1 修复移动端主导航隐藏与页头高度问题。
7. **旧定位清理**：首页、标准页、manifest、导出末行等不再出现「不代写」表述。

---

## 3. 文件清单（按职责）

| 类别 | 文件 |
|---|---|
| 文档 | `docs/P6-ITERATION-REPORT.md`（本报告）、`docs/05-P6实施方案.md`、`LEDGER.md` |
| 数据层 | `lib/db/schema.ts`、`db/migrations/0001_p6.sql`、`db/migrations/0002_p6.sql`、`scripts/migrate.mjs` |
| 仓储 | `lib/repo/agent-context.ts`、`lib/repo/ablation-evidence.ts` |
| AI / Agent | `lib/llm/invoke.ts`、`lib/agent/writing-context.ts`、`lib/agent/handoffs.ts`、`lib/agent/orchestrator.ts`、`lib/agent/handlers.ts`、`lib/agent/intents.ts`、`lib/agent/ablation.ts` |
| API / 页面 | `app/api/ablation/**`、`app/api/works/[workId]/retrospective/route.ts`、`app/api/export/[id]/route.ts`、`app/studio/actions.ts`、`app/studio/[id]/ablation/[experimentId]/page.tsx` 等 |
| 组件 / 样式 | `components/features/ActionNotice.tsx`、`components/features/WorkbenchShell.tsx`、`components/features/workbench-view.ts`、`components/features/DnaPanel.tsx`、`app/globals.css`、`app/layout.tsx` |
| 安全 / 工程 | `middleware.ts`、`next.config.ts`、`.env.example`、`.gitignore`、`.github/workflows/p6.yml` |
| 备份 | `scripts/backup.mjs`、`scripts/restore.mjs` |
| 回归 | `scripts/check-p6-1.mjs` ~ `scripts/check-p6-5.mjs`、`package.json` 脚本注册 |

---

## 4. 数据库变化

全部为**纯追加**，未改写既有 8 张旧表与 P0–P5 表的列数据。

| 表 | 用途 | 保护 |
|---|---|---|
| `schema_migrations` | 版本、checksum、应用时间 | 事务 + advisory lock；已应用版本跳过 |
| `writing_context_snapshots` | 写作上下文快照 | append-only，`supersedes_id` 指向旧快照，旧快照保留 |
| `agent_handoffs` | 角色交接 | `taskId` 必须同 owner+project |
| `llm_calls` | 逐次模型调用审计 | 只存 prompt 哈希与用量，不存明文 Key / 完整 Prompt |
| `ablation_provenance` | 实验生成条件 | 一实验一条，三元组归属校验 |
| `ablation_conclusions` | 规则结论状态 | owner+project+rule 主键，原子 upsert，只升不降 |

迁移机制：`db/schema.sql` 基线 + `db/migrations/0001_p6.sql`、`0002_p6.sql` 按序执行；生产路径拒绝 `db:reset`。备份/恢复方案已写入 `LEDGER.md` 第 4 章，本机演练通过。

---

## 5. 验证记录

| 验证项 | 结果 |
|---|---|
| `npm run typecheck` | PASS |
| `npm run build` | PASS（多次，含 nonce CSP 与全站动态渲染后） |
| `npm run check` | 42 PASS / 0 FAIL / 2 WARN（均为既有债务登记项） |
| `check:guest` / `check:token` / `check:rules` | PASS |
| `check:workbench` / `check:llm` / `check:pipeline` | PASS |
| `check:research` / `check:growth` / `check:polish` / `check:ablation` | PASS |
| `check:p6-1` ~ `check:p6-5` | PASS |
| P6-4 HTTP 实抽验 | CSP nonce 覆盖 24 个可执行脚本；跨站写 403；同源不被误拦；2MB+ 请求 413；不存在项目 404 |
| P6-5 真实签名会话 | 11 段场景全通；数据只写临时作者/项目并完整清理 |
| 备份恢复 | 备份 30 表 / 2541 行；临时库迁移 + 恢复行数一致；篡改备份被拒 |
| 独立深审 | 五个阶段每阶段至少两轮；所有 Must Fix / P1 修复后复审 PASS |

说明：批量并发跑回归时，`check:p6-1` 曾因 3100 服务瞬时不可用出现偶发失败，单独复跑通过；已在 CI 中以单 step 顺序启动服务与回归，避免同类抖动。

---

## 6. 真实模型状态

**PENDING / 待配置**，不是失败也不是通过。

- 本机缺少 `LLM_KEYLESS_ENDPOINT`、`LLM_KEYLESS_TOKEN`；`llm_settings` 表无 BYOK 凭证。
- 已验证的是：模型未配置时如实降级、额度占用/退还、有限重试、逐次审计、业务校验失败退款、Prompt/Key 不落明文。
- `check:p6-5` 的起草步骤实际输出为「模型未配置」降级；报告与台账均不宣称真实 AI 输出质量通过。
- 真实模型冒烟需在配置凭证后补跑，并与本报告分开记录。

---

## 7. 未完成事项与遗留债务

| 编号 | 事项 | 状态 |
|---|---|---|
| REQ-002 | Neon 连接串与域名；公网部署 | 阻塞中 |
| REQ-001 | 账号体系 / 跨设备同步 | 待运营决策 |
| DEBT-012 | 复盘与消融尚未统一走 `invokeModel`（起草已统一） | 待处理 |
| DEBT-013 | 真实模型凭证与冒烟 | 持续阻塞 |
| DEBT-014 | CSP `style-src` 仍保留 `unsafe-inline`（大量 inline style） | 待处理 |
| DEBT-015 | 缺少全局频率限制；chunked 请求可绕过 content-length 护栏 | 待部署层治理 |
| DEBT-016 | nonce CSP 要求 `force-dynamic`，牺牲静态/CDN 缓存收益 | 已登记 |
| — | 桌面/移动端为 UA + CSS 验收，未做真机逐帧/触摸验收 | 已如实标注 |

消融实验 V2/V3（自动发现、组合实验、强度调节、Playbook、发布数据）按用户约束**未提前实施**。

---

## 8. 下一阶段建议

1. **先解阻塞**：配好 Neon 连接串、域名与真实模型凭证；完成后单独做一次真实模型冒烟并更新报告状态。
2. **再上公网**：按 `LEDGER.md` 备份方案先备份，再跑 `npm run db:migrate`，最后发布；部署层补请求体与频率限制。
3. **收敛调用口径**：把复盘与消融的模型调用迁入 `invokeModel`，消除 DEBT-012；不要推倒已验证的退款路径。
4. **补真机验收**：用真实手机与桌面浏览器走一遍 P6-5 场景，记录触摸、滚动、键盘与小屏溢出。
5. **性能优化**：若上 CDN，评估 SRI 哈希 CSP 或按路由拆静态/动态策略，处理 DEBT-016。
6. **产品后续**：在真实使用数据积累后，再评估消融 V2/V3 是否启动。

---

## 9. 验收口径

本报告把「实现完成」「本地验证通过」「真实 AI 通过」「公网上线」分开表述：

- **已完成并通过**：P6-1~P6-5 的代码、数据库、回归与本地体验流程。
- **未通过但不是代码缺陷**：真实模型质量、公网可用性、真机体验。
- **不提前宣称**：消融 V2/V3、三路径统一调用、全局限流。

如需继续，请以本报告第 8 节为下一轮排期依据，不要跳过第 1 项阻塞。
