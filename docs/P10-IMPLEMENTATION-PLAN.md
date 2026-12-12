# P10 知识资产与作者个性化实施方案（问稿）

> 依据 `wengao-p8-p10-non-ux-iteration-requirements.md` 第三部分 §17–20（P10.1–P10.4）。
> 前置：P9 已收官提交 `42bf579`；P8 已建立删除事务、资产包、turnId、归属约束与 CI 门禁。
> 纪律：不重做 UX、不部署公网（REQ-003）、AI 建议不等于作者确认、作者原话不摘要不改写、不给总分。

## 1. 现状事实（P10.0 只读盘点）

| 能力 | 现状 | 缺口 |
|---|---|---|
| 思想对象 | `idea_cards` 六类 objectType + 五来源 + 三态（pending/confirmed/excluded），P7 已可就地确认/排除 | 卡片彼此无关系；无支持/反驳/依赖/来源链，无法跨文章复用 |
| 资产包 | `lib/asset-package/service.ts` 导出 18 节，导入按节重建项目 | DEBT-021：导出写 `idea_cards`，导入读 `ideaCards`，思想卡从未真正导入；即使修键名也会清空 status/sourceRef/supports/counter/confirmedRef |
| 文章→资产 | `works` 有 retrospective，章节正文可导出 Markdown | 无「文章写完反哺思想资产」流程；无查重、原文定位和作者确认 |
| 写作 DNA | `style_profiles` 五维分数 + 证据；只读分析页 | 统计观察不参与起草；作者不能确认/关闭偏好；一次修改可能被误当成固化偏好 |
| 长期检索 | `searchKnowledge` 按 owner/project 检索知识源 chunk | 无跨项目思想资产检索；无按确认状态/关系类型/时间筛选；排除项可能复活 |
| 删除与迁移 | `project-lifecycle.ts` 统一项目作用域删除；`p8-migrate`/`p9-migrate` 自包含 | 新表需纳入删除清单与资产包；历史迁移 checksum 不可改 |

## 2. 数据库变更（纯追加迁移 `0013_p10.sql`）

| 新表 | 关键字段 | 生命周期 |
|---|---|---|
| `idea_relations` | owner/project/from/to/relation/supports\|refutes\|derives_from\|depends_on\|contradicts\|related_to\|sourced_from/来源 user\|ai/状态 pending\|confirmed\|excluded/reason/confirmed_ref | 项目作用域，随项目删除；思想卡删除需清理关联边 |
| `asset_extraction_suggestions` | owner/project/chapter/quote/offset/length/object_type/content/dedupe_key/status pending\|confirmed\|rejected\|modified/reason/turn_id | 项目作用域；作者确认后写 `idea_cards` 并保留原文位置 |
| `style_preferences` | owner/dimension/mode observed\|preferred\|suggested/enabled/value/scope_project_id | 作者级；项目删除不删偏好，仅清空项目级 scope |
| `style_feedback` | owner/project/chapter/action adopted\|modified\|rejected/preference_key/turn_id | 项目作用域；只记录行为，不自动固化偏好 |

`scripts/p10-migrate.mjs` 自包含应用 0013；不动 0001–0012、不改历史 checksum。

## 3. 分阶段实施与验收

### P10.1 思想对象关系网络（含 DEBT-021）
- `lib/agent/relation-types.ts`：七类关系常量与约束（related_to 不得自动升级为支持/证明；sourced_from 指向知识源/原文位置）。
- `lib/repo/idea-relations.ts`：新增/建议/确认/排除/查询/删除端点关联；所有读写带 owner，端点跨 owner 拒绝。
- `deleteIdeaRelationsFor(owner, ideaIds)` 防止删除思想卡后留孤儿边。
- 修复资产包：`idea_cards` 键名统一、保留 status/sourceRef/supports/counter/objectType/confirmedRef；新增 `idea_relations` 节导出导入并重映射端点 id、保留关系来源与确认态。
- `check:p10-relations.mjs`：支持/反驳/依赖/来源查询；AI 建议未确认不标事实；跨 owner 拒绝；删除不留孤儿；资产包往返思想卡与关系完整。

### P10.2 文章完成后知识反向沉淀
- `lib/knowledge/extract.ts`：确定性抽取候选（新观点/经历/证据/反例/待验证事实/表达偏好），每条带 quote、offset、来源章节；与已有思想卡做规范化查重，不为同一句重复产卡。
- `lib/repo/asset-extraction.ts`：候选落表、dedupe_key 幂等、作者确认写 `idea_cards`（status=confirmed，sourceRef 指回章节位置）、拒绝保留原因、修改保留原文依据。
- `check:p10-extract.mjs`：重复运行不重复；每条保留原文位置；拒绝不进确认库；确认资产可被 P10.4 检索到。

### P10.3 写作 DNA 参与个性化写作
- `lib/style/preferences.ts`：偏好条目区分 observed/preferred/suggested；`expressionForDraft(ctx)` 只返回当前项目已确认且启用的偏好，推断项不冒充作者确认。
- `lib/repo/style-preferences.ts`：作者可确认/修改/关闭/删除偏好；按项目选择使用场景；记录采纳/修改/拒绝反馈但不自动固化。
- `lib/agent/draft-spec.ts` 增可选表达偏好段，由 `handleDraft` 读取 owner 偏好后注入；关闭后不注入。
- `check:p10-dna.mjs`：关闭不注入、不同项目不同偏好、推断项不伪装确认、反馈不自动变成偏好。

### P10.4 长期个人知识上下文
- `lib/repo/personal-knowledge.ts` + `app/api/knowledge/personal/route.ts`：owner 范围跨项目检索观点/经历/论据/已确认知识；按主题、来源、时间、确认状态、关系类型筛选；返回来源项目与原文位置。
- 时间敏感资料显示 sourceTime，过期默认不当当前事实；excluded 内容不进已确认集合；无凭证泄漏。
- `check:p10-personal.mjs`：跨项目只同 owner、可跳转来源、过期与排除正确、资产可导出/备份/删除（复用 P8 能力）。

### P10 收尾
- `docs/P10-ITERATION-REPORT.md`、台账变更与 DEBT-021 状态更新。
- 全量门禁：typecheck/lint/check/build + P8 九套 + P9 六套 + P10 四套 + 既有 p7/pipeline 回归。
- 真人盲评、公网与生产 Neon 仍按 DEBT-018/REQ-002/DEBT-017 阻塞，不代填。

## 4. 不做边界
- 不重做页面/导航/编辑器（UX-7 已收官）；不引入图数据库、向量库、新依赖。
- 不把 AI 建议自动写成作者观点；不给知识资产打总分；不导出任何密钥。
- 不修改 0001–0012 历史迁移与 `schema_migrations` 记录。

## 5. 回滚
- 0013 纯追加；失败 DROP 新表/新列即可。资产包修复保持格式版本 1 且向前兼容（新节缺失视为空数组）。
