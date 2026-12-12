# P8 数据安全与可靠性迭代报告（问稿）

> 依据用户提供的 `wengao-p8-p10-non-ux-iteration-requirements.md` 第一/四/五部分实施。
> P8.0 方案 `docs/P8-IMPLEMENTATION-PLAN.md`（提交 `b757747`），本轮完成 P8.1–P8.10。
> 阶段只做本地版（REQ-003），不部署公网；不重复 UX-7 的 UI/交互改造，不清空数据库、不自动清孤儿。

## 1. 交付清单与提交

| 阶段 | 内容 | 提交 |
|---|---|---|
| P8.0 | 三路只读盘点 + 31 表归属 + L3 实施方案（独立挑刺 6 MUST/3 SHOULD 全修） | `b757747` |
| P8.1–8.3 | 配额原子占额/reservation、Agent 任务终态与僵尸回收、服务端幂等 | `558417b` |
| P8.4–8.5 | 项目删除完整性、章节版本 CAS 与历史 | `623ca30` |
| P8.6–8.8 | 资产包 ZIP/导入导出、加密备份、密钥 v1→v2 分离与轮换、Repository 归属约束 | `b862390` |
| P8.9 | 不可信知识内容边界（资料隔离 + 四类注入语料） | `4e6a72c` |
| P8.10 | turnId 全链路贯穿、联查仓储与 API、CI Node 22 与分层门禁 | 本报告同批提交 |

## 2. 各阶段落地

- **P8.1 配额**：`llm_quota_reservations` + 原子 `UPDATE ... WHERE used < limit RETURNING`，DB 级幂等退款；`consumeQuota` 返回 `accepted`，`invokeModel` 成功 commit / 失败 refund（reservationId 幂等）；跨 UTC 退原日、custom 不占额、超时预留 GC。
- **P8.2 任务**：`transitionAgentTask` 统一状态机（CAS + 合法迁移表），`runTurn` 全异常路径收尾（未 settled 则按当前版本标 failed/cancelled，错误摘要走安全白名单），心跳 `heartbeatAt` 与僵尸 `reclaimStaleTasks`（15 分钟无心跳仍 running 判僵尸，只标失败不重放 LLM）。
- **P8.3 幂等**：`idempotency_operations` + `chat-idempotency.ts` 接入 `/api/chat`：同 key 连续/并发只一次、同 key 不同内容 409、in_progress 返回原任务、done 原样重放消息；清理只删超期记录。
- **P8.4 删除**：`deleteProjectCascade` 单事务先子后父清全部项目作用域表，作者级数据保留；运行中任务拒绝删除；最小删除审计；归档只写时间戳。
- **P8.5 版本**：`content_version` 自增 + append-only `chapter_versions`；CAS 冲突返回 conflict；恢复生成新版本、旧版不被覆盖。
- **P8.6 资产包**：自实现 store ZIP（无新依赖）+ manifest 校验 + ID 重映射单事务导入 + 两个 API；`wgbk2` 加密备份（backup `--encrypt` / restore 自动识别、错密钥与篡改拒绝、明文兼容）。
- **P8.7 密钥**：`secret.ts` v1/v2 双格式，新写入走 `APP_ENCRYPTION_KEY`，cookie 签名仍用 `SESSION_SECRET`；`rotate-encryption-key.mjs` 默认 dry-run、`--apply` 逐行事务轮换、失败保留原密文、日志无明文。
- **P8.8 归属**：七个只按 projectId 的仓储压入 ownerId（只读 join projects、写入前 assert），11 处调用方与相关测试脚本同步。
- **P8.9 不可信边界**：`lib/agent/untrusted.ts` 提供 `untrustedSystemRule` / `wrapUntrustedData`（正文逐字保留）；research 命中摘要、handleResearch 回显、起草 materials/counter/retrieval、writing-context 三处、ablation 旁路均加边界；system 角色注入不可变规则且不含资料正文；资料文本不影响驾驶等级、不能自我授权越权。
- **P8.10 追踪/CI**：一次 `runTurn` 生成 `turnId` 贯穿消息/任务/快照/交接/思想对象/LLM 审计；`traceByTurnId` 只读联查仓储 + `GET /api/trace/[turnId]`（owner 隔离、只返回 id 与安全元数据），SSE done 事件回传 turnId；两个 workflow 升 Node 22，p6.yml 补 typecheck/lint 与 P7/P8 确定性回归，新增 `workflow_dispatch` 受控 `model-live.yml`（密钥从 Secrets 临时写入、不回显、不依赖本机 .env.local）。

## 3. 验证矩阵

| 入口 | 覆盖 | 结果 |
|---|---|---|
| `check:p8-quota` / `tasks` / `idempotency` | 配额并发/跨零点/降级、任务状态机/僵尸/取消、幂等冲突/重放/清理 | 全通过 |
| `check:p8-delete` / `assets` / `keys` / `ownership` | 删除完整性+版本 CAS、ZIP+资产包+备份加密、密钥轮换、归属边界 | 全通过 |
| `check:p8-untrusted` | 中/英/嵌套引用/伪造 system 四类注入语料 + 注入式 fetch | 7 组全通过 |
| `check:p8-trace` | 六段链路、跨 owner 隔离、无正文/密钥/Prompt、审计字段 | 全通过 |
| `check:p7` / `check:growth` / `check:research` / `check:polish` / `check:p6-2` / `check:llm` | 既有业务回归（含修复 P8.8 改签名后的陈旧测试脚本） | 全通过 |
| `typecheck` / `lint` / `check`（机械自检） | 严格 TS、ESLint、标准自检 | 0 error / 0 lint issue / 42 PASS 0 FAIL 2 WARN |

真实模型 live（`check:model:live` / `check:p7:live`）不进普通 CI，归入 `model-live.yml` 手动受控流水线；本地已接入自备 Key 的历史冒烟见 `docs/17` 与 UX-7 报告，本轮不重复真机调用。

**隔离库恢复演练（P8.6）**：在完全独立的 `wengao_drill` 库上走完整链路——完整迁移链建表 → 造标记数据 → `db:backup --encrypt` 生成 wgbk2 → 删除标记数据模拟丢失 → `db:restore` 解密恢复 → 校验标记数据完整回来 → 错误密钥拒绝且不破坏库，8 项全过。演练全程不读写真实 `wengao` 库（仅作只读备份源对照），演练库与演练备份文件已清理。

## 4. 已知边界与阻塞

- 历史孤儿数据：本地库扫描所得，未自动清理；清理需备份、隔离演练与运维决策（见 `docs/P8-DATA-LIFECYCLE.md` §2）。
- 生产 Neon 真实 WebSocket 事务路径未验证（DEBT-017，随 REQ-002 连接串解决）。
- 真实用户 5–10 人任务验收未做（DEBT-018，不可用开发者自测冒充）。
- `model-live.yml` 需在 GitHub 配置受保护 environment `model-live` 与 Secrets（`LIVE_DATABASE_URL` / `LIVE_SESSION_SECRET`）后才可手动触发；未配置时该流水线不会运行。
- 组件体积 WARN（ChapterEditor 等 4 文件）为既有技术债，见 `LEDGER.md` DEBT-001。

## 5. 交接

- 详细设计真源：`docs/P8-IMPLEMENTATION-PLAN.md` / `docs/P8-DATA-LIFECYCLE.md` / `docs/P8-KEY-MANAGEMENT.md`。
- 所有 P8 回归均为确定性脚本（真库 + 注入式 fetch），不连接生产库、不依赖真实模型凭证；新增脚本已登记 `package.json` 与 CI。
