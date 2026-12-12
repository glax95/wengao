# P8 数据生命周期与归属边界（问稿）

> 本文是 P8.4 / P8.5 / P8.6 / P8.8 的长期真源：项目删除完整性、章节版本、资产包、Repository 归属。
> 不变纪律：作者级数据（规则本体、写作画像、知识源、配额）不随项目删除；删除单事务、失败整体回滚；归档不删数据。

## 1. 归属模型

```
users (owner)
└─ projects (project_id, owner_id)
   ├─ chapters ── chapter_versions(P8.5)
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
```

`llm_quotas` / `llm_quota_reservations` / `idempotency_operations` 为 owner 级或全局，不随项目删除。

## 2. 项目删除（`lib/repo/project-lifecycle.ts`）

- `deleteProjectCascade(ownerId, projectId)`：单一事务内「先子后父」删除全部项目作用域表；通过 `work_id` 间接归属的 metrics/experiments 一并清理；规则本体、画像、知识源、配额保留。
- 运行中 / 待处理任务拒绝删除，无部分副作用；`deleteProjectAction` 向作者显示对应提示。
- 删除审计写 `project_deletion_events`，只含元数据与逐表行数，不含正文。
- 归档 `archiveProject` 只写 `archived_at`，不删任何数据。
- 历史孤儿数据（本地库扫描所得）不自动清理：需先备份、隔离演练、运维决策；不重建库。

## 3. 章节版本（`lib/repo/chapter-versions.ts`）

- `chapters.content_version` 默认 1，每次内容变更事务内原子自增并追加一行 `chapter_versions`（append-only）。
- 传 `expectedVersion` 走 CAS：版本不符返回 `conflict`，绝不静默覆盖其他会话改动；不传则退化为无 CAS 更新（兼容旧编辑器），但仍写历史。
- `restoreChapterVersion` 是以新版本号恢复历史，不是回滚：旧版本全部保留；`listChapterVersions` 供历史回溯。
- 迁移 `0008` 为纯追加，旧行 `content_version=1`，不回填、不重建。

## 4. 资产包（P8.6，`lib/asset-package/`）

- 无新增依赖：自实现 store 模式 ZIP（CRC32 + 解压上限防 Zip Bomb），manifest 逐段计数 + 哈希。
- 导出（`GET /api/asset-package/[id]`）：按 owner 校验，导出 project / chapters / messages / ideas / outline / ablation / works / audits 等，凭据字段剔除，不导出密钥。
- 导入（`POST /api/asset-package/import`）：先 preflight 再单事务建新项目，做 chapter/message/idea/outline/ablation/work 的 ID 重映射；任一步失败整体回滚；规则关联因 ruleId 不可跨空间复用而保守跳过并提示。
- 资产包不等于数据库备份：前者是项目级可迁移内容，后者是全库容灾；两者格式与恢复路径不同。

## 5. Repository 归属约束（P8.8）

- `lib/repo/writing.ts` 中 `getChapters / addChapter / listInterviews / addInterview / listAudits / addAudit / bookStats` 等原「只按 projectId」函数已压入 `ownerId`：只读用 `join projects` 双条件，写入前 `assertOwnsProject`。
- 所有调用方（app/studio/actions、api/chat、api/works、agent/writing-context、三个 studio 页、相关测试脚本）已同步新签名。
- 验收 `check:p8-ownership`：跨 owner 只读返回空、写入抛错、统计归零，越权数据不落库。

## 6. 验证入口

- `check:p8-delete`：全表删除完整性 / 作者级保留 / 跨 owner 无副作用 / 运行中拒绝 / 审计 / 版本 CAS / 恢复。
- `check:p8-assets`：ZIP 往返 / Zip Bomb / manifest 校验 / 导入导出闭环 / 失败回滚。
- `check:p8-ownership`：归属边界。
- `check:p8-trace`：turnId 六段链路 + owner 隔离 + 无敏感泄露。
