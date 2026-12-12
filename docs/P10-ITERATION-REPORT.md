# P10 知识资产与作者个性化 · 迭代报告（问稿）

> 依据 `wengao-p8-p10-non-ux-iteration-requirements.md` 第三部分 §17–20。
> 实施方案：`docs/P10-IMPLEMENTATION-PLAN.md`。本地版交付（REQ-003），不部署公网、不连生产库。
> 三条不变纪律保持：无依据不落库、不给总分、核心规则作者签字；作者原话不摘要不改写。

## 1. 完成情况

| 阶段 | 交付 | 验证 |
|---|---|---|
| P10.0 | 只读盘点（思想卡/知识/DNA/资产包/删除链路）与 L3 方案 | `docs/P10-IMPLEMENTATION-PLAN.md` |
| P10.1 | 七类思想关系 + 作者确认机制 + DEBT-021 资产包修复 | `check:p10-relations` 7 组 ALL PASS |
| P10.2 | 文章→资产确定性抽取、查重、作者处置 | `check:p10-extract` 5 组 ALL PASS |
| P10.3 | 作者可控偏好参与起草、反馈不固化 | `check:p10-dna` 5 组 ALL PASS |
| P10.4 | 跨项目个人知识上下文与只读 API | `check:p10-personal` 4 组 ALL PASS |

## 2. 关键设计决策

- **关系不是证明**：七类关系中 `related_to` 永不升级为支持/反驳；AI 建议默认 `pending`，作者确认须给凭据（消息/操作 id），已排除关系不可再次改写。关系两端必须同 owner，删思想卡即清边，不留孤儿。
- **资产包完整往返**：导出/导入统一 `idea_cards`（修复 DEBT-021），保留 status/sourceRef/supports/counter/objectType/confirmedRef；新增 `idea_relations` 节，端点 id 重映射、关系来源与确认态原样保留；缺失端点的旧包跳过而不制造悬空边。旧包无新节时按空数组兼容。
- **反向沉淀只提取，不擅自落库**：候选按句逐字保留 quote + offset/length，不摘要不改写；规范化查重（完全相同或 2-gram Jaccard ≥ 0.8）避免同一资产反复沉淀；只有作者确认/修改才写 `idea_cards`，`sourceRef` 回指 `chapter:<id>@<offset>`；拒绝必须给原因且候选保留。
- **偏好由作者控制**：`observed`（统计观察）与 `suggested`（系统建议）永远不进起草 Prompt；只有 `preferred` 且 `enabled`、全局或当前项目可见的偏好才写入 `DraftTaskSpec`，并明确标注「作者主动确认，不代表普遍规律」。采纳/修改/拒绝只写 `style_feedback`，不自动固化成偏好。删项目只清项目级 scope，不删作者级 DNA。
- **长期上下文诚实**：只按 owner 检索；excluded 资产与未确认关系默认不进已确认集合；每条结果带来源项目与原文位置；资料 `sourceTime` 独立于 `createdAt`，超过 365 天标 `stale`，`currentOnly` 可过滤；知识源凭证不下发。

## 3. 数据库与接口

- 迁移 `0013_p10.sql`（`scripts/p10-migrate.mjs` 自包含应用）：`idea_relations`、`asset_extraction_suggestions`、`style_preferences`、`style_feedback`，全部纯追加，不动 0001–0012 与历史 checksum。
- 新表纳入 `project-lifecycle.ts` 删除清单；作者级偏好只清 scope。
- 只读 API `GET /api/knowledge/personal`：路由内 `requireOwnerId()`，支持 project/主题/来源/对象类别/关系类型/时间筛选；结果不含凭证与密钥。

## 4. 门禁结果

| 检查 | 结果 |
|---|---|
| P10 四套回归 | 全绿（relations / extract / dna / personal） |
| P9 六套 + P8 九套 | 全绿，无回归（新增表纳入删除事务，须先应用 0013） |
| 既有回归 | P0–P7 核心、P6 全部、UX-2~UX-6、UX-7 六套全绿 |
| `npm run typecheck` | 0 error |
| `npm run lint` | 0 warning / 0 error |
| `npm run check` | 43 PASS / 0 FAIL / 1 WARN（既有组件体积技术债 DEBT-001） |
| `npm run build` | 成功 |
| 真实模型 | `check:model:live` 端到端全过；`check:p7:live` 五场景全过（真实网络/pinnedFetch，不注入 fetch） |

## 5. 遗留与边界

- **真人评测**：关系建议的准确率、偏好起草是否更贴合作者、跨项目检索是否有实际收益，需真实作者盲评；脚本不代填（延续 DEBT-018）。
- **不做**：不重做 UX-7 页面、不引入图/向量数据库、不把 AI 建议自动写成作者观点、不给知识资产打总分、不导出密钥。
- **阻塞**：公网部署 REQ-002、生产 Neon 事务 DEBT-017、真实用户 5–10 人验收 DEBT-018 仍未解决；本轮不冒充通过。
